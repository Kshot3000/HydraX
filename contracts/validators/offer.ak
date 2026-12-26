//// Holds what someone offers until another person pays the price, or the owner takes it back.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, PolicyId, Value}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}

pub type Offer {
  /// Gets the price, and is the only one who can take the offer back.
  owner: Address,
  /// The exact price, including the ada that must go with a token.
  lovelace: Int,
  policy: PolicyId,
  name: AssetName,
  /// Zero when the price is in ada only.
  quantity: Int,
}

pub type Action {
  TakeBack
  /// Says which output pays the owner.
  Accept { paid_by: Int }
}

validator offer {
  spend(
    datum: Option<Offer>,
    action: Action,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(terms) = datum
    when action is {
      TakeBack -> {
        expect VerificationKey(key) = terms.owner.payment_credential
        list.has(self.extra_signatories, key)
      }
      Accept { paid_by } -> {
        expect Some(output) = list.at(self.outputs, paid_by)
        and {
          output.address == terms.owner,
          output.value == price(terms),
          // Anything attached could keep the owner's wallet from spending it.
          output.datum == NoDatum,
          output.reference_script == None,
          // One output must never pay for two offers, here or in another contract.
          list.all(
            self.inputs,
            fn(input) {
              input.output_reference == own_ref || is_plain(
                input.output.address,
              )
            },
          ),
          self.withdrawals == [],
          assets.is_zero(self.mint),
        }
      }
    }
  }

  else(_) {
    fail
  }
}

fn price(o: Offer) -> Value {
  assets.from_lovelace(o.lovelace)
    |> assets.add(o.policy, o.name, o.quantity)
}

fn is_plain(address: Address) -> Bool {
  when address.payment_credential is {
    VerificationKey(_) -> True
    Script(_) -> False
  }
}

// Tests

const maya: VerificationKeyHash =
  #"00000000000000000000000000000000000000000000000000000001"

const thief: VerificationKeyHash =
  #"00000000000000000000000000000000000000000000000000000002"

const usdcx: PolicyId =
  #"31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66"

const own_ref = OutputReference { transaction_id: #"aa", output_index: 0 }

const at_contract =
  address.from_script(
    #"00000000000000000000000000000000000000000000000000000009",
  )

const mayas_offer =
  Offer {
    owner: address.from_verification_key(maya),
    lovelace: 1_200_000,
    policy: usdcx,
    name: "USDCx",
    quantity: 5_000_000,
  }

fn paid(o: Offer) -> Output {
  Output {
    address: o.owner,
    value: price(o),
    datum: NoDatum,
    reference_script: None,
  }
}

fn accepted() -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input {
        output_reference: own_ref,
        output: Output {
          address: at_contract,
          value: assets.from_lovelace(20_000_000),
          datum: InlineDatum(mayas_offer),
          reference_script: None,
        },
      },
      Input {
        output_reference: OutputReference {
          transaction_id: #"bb",
          output_index: 0,
        },
        output: Output {
          ..paid(mayas_offer),
          address: address.from_verification_key(thief),
        },
      },
    ],
    outputs: [paid(mayas_offer)],
    extra_signatories: [thief],
  }
}

fn allows(action: Action, tx: Transaction) -> Bool {
  offer.spend(Some(mayas_offer), action, own_ref, tx)
}

/// The same trade, but with another output for the owner.
fn allows_output(output: Output) -> Bool {
  allows(Accept(0), Transaction { ..accepted(), outputs: [output] })
}

test the_price_buys_it() {
  allows(Accept(0), accepted())
}

test the_price_can_be_ada_only() {
  let terms = Offer { ..mayas_offer, quantity: 0 }
  offer.spend(
    Some(terms),
    Accept(0),
    own_ref,
    Transaction { ..accepted(), outputs: [paid(terms)] },
  )
}

test the_owner_takes_it_back() {
  allows(
    TakeBack,
    Transaction { ..accepted(), outputs: [], extra_signatories: [maya] },
  )
}

test nobody_else_takes_it_back() {
  !allows(TakeBack, accepted())
}

test too_little_token() {
  !allows_output(
    Output {
      ..paid(mayas_offer),
      value: price(Offer { ..mayas_offer, quantity: 4_999_999 }),
    },
  )
}

test too_little_ada() {
  !allows_output(
    Output {
      ..paid(mayas_offer),
      value: price(Offer { ..mayas_offer, lovelace: 1_199_999 }),
    },
  )
}

test another_token() {
  !allows_output(
    Output {
      ..paid(mayas_offer),
      value: price(Offer { ..mayas_offer, policy: #"ff" }),
    },
  )
}

test junk_added() {
  !allows_output(
    Output {
      ..paid(mayas_offer),
      value: assets.add(price(mayas_offer), #"ff", "junk", 1),
    },
  )
}

test paid_to_someone_else() {
  !allows_output(
    Output {
      ..paid(mayas_offer),
      address: address.from_verification_key(thief),
    },
  )
}

test paid_to_the_owners_key_with_the_thiefs_stake() {
  !allows_output(
    Output {
      ..paid(mayas_offer),
      address: address.with_delegation_key(mayas_offer.owner, thief),
    },
  )
}

test data_attached() {
  !allows_output(Output { ..paid(mayas_offer), datum: InlineDatum(0) })
}

test points_at_the_wrong_output() fail {
  allows(Accept(1), accepted())
}

test points_before_the_first_output() fail {
  allows(Accept(-1), accepted())
}

test one_payment_for_two_offers() {
  let tx = accepted()
  expect [own, ..] = tx.inputs
  let second = Input {
    ..own,
    output_reference: OutputReference { transaction_id: #"cc", output_index: 0 },
  }
  !allows(Accept(0), Transaction { ..tx, inputs: [second, ..tx.inputs] })
}

test together_with_minting() {
  !allows(
    Accept(0),
    Transaction { ..accepted(), mint: assets.from_asset(#"ff", "x", 1) },
  )
}

test together_with_a_withdrawal() {
  !allows(
    Accept(0),
    Transaction {
      ..accepted(),
      withdrawals: [Pair(address.VerificationKey(thief), 0)],
    },
  )
}

test without_terms() fail {
  offer.spend(None, Accept(0), own_ref, accepted())
}
