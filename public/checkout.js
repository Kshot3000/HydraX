// Adds <hydrax-pay> to a web shop: a button that asks for a USDCx payment and tells the page when it arrives.
// How to use it: https://github.com/Kshot3000/HydraX/blob/main/docs/checkout.md
;(() => {
  const home = new URL('.', document.currentScript.src).href
  const EVERY = 2000
  const LOOK_FOR = 30 * 60_000
  const newRef = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, '0')).join('')

  class HydraxPay extends HTMLElement {
    #button
    #ref
    #until = 0
    #timer
    #looking = false
    #paid = false

    connectedCallback() {
      if (!this.#button) {
        const root = this.attachShadow({ mode: 'open' })
        root.innerHTML = `<style>
          :host { display: inline-block }
          button { font: 600 17px/1.2 system-ui, sans-serif; min-height: 52px; width: 100%; padding: 0 24px; border: 1px solid #ffffff40; border-radius: 14px; background: #07080a; color: #fff; cursor: pointer }
          button:focus-visible { outline: 3px solid #8ab4ff; outline-offset: 2px }
          button:disabled { cursor: default }
        </style><button type="button" aria-live="polite"></button>`
        this.#button = root.querySelector('button')
        this.#button.addEventListener('click', () => this.#open())
        this.#label(`Pay ${this.getAttribute('amount')} USDCx`)
      }
      document.addEventListener('visibilitychange', this.#wake)
      // After a reload, an order that was already paid shows it.
      if (this.getAttribute('ref')) void this.#look()
    }

    disconnectedCallback() {
      clearTimeout(this.#timer)
      document.removeEventListener('visibilitychange', this.#wake)
    }

    /** Ten characters that tell this payment from others. A shop's server can choose it, for each order. */
    get reference() {
      return this.getAttribute('ref') || (this.#ref ??= newRef())
    }

    #details(more) {
      return new URLSearchParams({ to: this.getAttribute('to') ?? '', amount: this.getAttribute('amount') ?? '', ref: this.reference, ...more })
    }

    #label(text) {
      this.#button.textContent = text
    }

    #open() {
      window.open(`${home}app.html#pay?${this.#details({ note: this.getAttribute('note') ?? '' })}`, '_blank', 'noopener')
      this.#label('Waiting for your payment')
      this.#until = Date.now() + LOOK_FOR
      void this.#look()
    }

    #wake = () => {
      if (!document.hidden && Date.now() < this.#until) void this.#look()
    }

    async #look() {
      if (this.#looking || this.#paid) return
      this.#looking = true
      clearTimeout(this.#timer)
      const answer = await fetch(`${home}api/paid?${this.#details()}`).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      this.#looking = false
      if (answer?.paid) {
        this.#paid = true
        this.#label('Paid ✓')
        this.#button.disabled = true
        this.dispatchEvent(new CustomEvent('hydrax-paid', { bubbles: true, detail: { ref: this.reference, received: answer.received } }))
      } else if (Date.now() < this.#until && this.isConnected) this.#timer = setTimeout(() => void this.#look(), EVERY)
    }
  }
  if (!customElements.get('hydrax-pay')) customElements.define('hydrax-pay', HydraxPay)
})()
