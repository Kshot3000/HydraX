//// A register's cash drawer. Anyone can put money in, and only head office can take it out.
////
//// A payment tops up the drawer that is already there. So the customer sends no ada along, a register is always one
//// output however much it sells, and nobody at the till can reach the money.

use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address, Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}

pub type Drawer {
  /// The only key that can empty it.
  owner: VerificationKeyHash,
  /// Which register it belongs to.
  id: ByteArray,
  /// The only token it takes.
  policy: PolicyId,
  name: AssetName,
}

pub type Action {
  Empty
  Pay
}

validator drawer {
  spend(
    datum: Option<Drawer>,
    action: Action,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(terms) = datum
    when action is {
      Empty -> list.has(self.extra_signatories, terms.owner)
      Pay -> {
        // With one contract in each payment, no output can count for two drawers.
        expect [own] = list.filter(self.inputs, is_locked)
        expect [kept, ..] = self.outputs
        let before = own.output.value
        let added = assets.quantity_of(kept.value, terms.policy, terms.name) - assets.quantity_of(
          before,
          terms.policy,
          terms.name,
        )
        and {
          own.output_reference == own_ref,
          added > 0,
          // Everything else stays as it was, so nobody can fill a drawer with junk.
          kept.value == assets.add(before, terms.policy, terms.name, added),
          kept.address == own.output.address,
          kept.datum == own.output.datum,
          kept.reference_script == None,
        }
      }
    }
  }

  else(_) {
    fail
  }
}

fn is_locked(input: Input) -> Bool {
  when input.output.address.payment_credential is {
    Script(_) -> True
    _ -> False
  }
}

// Tests

const office: VerificationKeyHash =
  #"00000000000000000000000000000000000000000000000000000001"

const customer: VerificationKeyHash =
  #"00000000000000000000000000000000000000000000000000000002"

const usdcx: PolicyId =
  #"31dde3db98ad05feb688d4dbb146b3b6054e1246cbcef98c79b0bf66"

const own_ref = OutputReference { transaction_id: #"aa", output_index: 0 }

const at_contract: Address =
  address.from_script(
    #"00000000000000000000000000000000000000000000000000000009",
  )

const register_7 =
  Drawer { owner: office, id: #"07", policy: usdcx, name: "USDCx" }

fn holding(quantity: Int) -> Output {
  Output {
    address: at_contract,
    value: assets.from_lovelace(1_700_000)
      |> assets.add(usdcx, "USDCx", quantity),
    datum: InlineDatum(register_7),
    reference_script: None,
  }
}

fn customers_input() -> Input {
  Input {
    output_reference: OutputReference { transaction_id: #"bb", output_index: 0 },
    output: Output {
      address: address.from_verification_key(customer),
      value: assets.from_lovelace(5_000_000)
        |> assets.add(usdcx, "USDCx", 50_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  }
}

/// The drawer holds 100, and the customer's transaction leaves `kept` in its place.
fn sale(kept: Output) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    inputs: [
      Input { output_reference: own_ref, output: holding(100_000_000) },
      customers_input(),
    ],
    outputs: [kept],
    extra_signatories: [customer],
  }
}

fn allows(action: Action, tx: Transaction) -> Bool {
  drawer.spend(Some(register_7), action, own_ref, tx)
}

test a_customer_pays() {
  allows(Pay, sale(holding(104_500_000)))
}

test the_first_sale_of_an_empty_drawer() {
  let tx = sale(holding(4_500_000))
  allows(
    Pay,
    Transaction {
      ..tx,
      inputs: [
        Input { output_reference: own_ref, output: holding(0) },
        customers_input(),
      ],
    },
  )
}

test head_office_empties_it() {
  allows(Empty, Transaction { ..sale(holding(0)), extra_signatories: [office] })
}

test nobody_else_empties_it() {
  !allows(Empty, sale(holding(0)))
}

test taking_money_out_as_a_payment() {
  !allows(Pay, sale(holding(99_999_999)))
}

test paying_nothing() {
  !allows(Pay, sale(holding(100_000_000)))
}

test taking_the_ada() {
  let kept = holding(104_500_000)
  !allows(
    Pay,
    sale(
      Output {
        ..kept,
        value: assets.from_lovelace(1_699_999)
          |> assets.add(usdcx, "USDCx", 104_500_000),
      },
    ),
  )
}

test adding_junk() {
  let kept = holding(104_500_000)
  !allows(
    Pay,
    sale(Output { ..kept, value: assets.add(kept.value, #"ff", "junk", 1) }),
  )
}

test moving_it_elsewhere() {
  let kept = holding(104_500_000)
  !allows(
    Pay,
    sale(Output { ..kept, address: address.from_verification_key(customer) }),
  )
}

test staking_its_ada() {
  let kept = holding(104_500_000)
  !allows(
    Pay,
    sale(
      Output {
        ..kept,
        address: address.with_delegation_key(at_contract, customer),
      },
    ),
  )
}

test changing_the_owner() {
  let kept = holding(104_500_000)
  !allows(
    Pay,
    sale(
      Output {
        ..kept,
        datum: InlineDatum(Drawer { ..register_7, owner: customer }),
      },
    ),
  )
}

test attaching_a_script() {
  let kept = holding(104_500_000)
  !allows(Pay, sale(Output { ..kept, reference_script: Some(#"09") }))
}

test the_drawer_in_the_wrong_place() {
  let tx = sale(holding(104_500_000))
  !allows(
    Pay,
    Transaction {
      ..tx,
      outputs: [customers_input().output, holding(104_500_000)],
    },
  )
}

test one_payment_for_two_drawers() fail {
  let tx = sale(holding(104_500_000))
  let second = Input {
    output_reference: OutputReference { transaction_id: #"cc", output_index: 0 },
    output: holding(100_000_000),
  }
  allows(Pay, Transaction { ..tx, inputs: [second, ..tx.inputs] })
}

test without_terms() fail {
  drawer.spend(None, Pay, own_ref, sale(holding(104_500_000)))
}
