# Diamond pre-trade guard for Hermes Agent

Check a Base token’s contract controls, name and market activity before a swap. The plugin uses free checks and never asks for a wallet key or makes a payment.

**[Try a free token check](https://diamond.btc-intel.workers.dev/checkout?product=token_risk&ref=hermes)** · [See the current price](https://diamond.btc-intel.workers.dev/api/offers?product=token_risk&max_usdc=0.10) · [Install the plugin](#install)

Choose **Use example** for Wrapped Ether on Base, then **Run free check**. To check your own token, enter only its public contract address. A low score does not establish that a token is safe or sellable.

## Checking a flash loan on Base?

[Diamond Flash Loan Preflight](flash-loan/) checks Aave V3 liquidity, the current fee and estimated repayment for USDC, WETH or cbBTC. Run it separately with Node.js 22 or later. The preflight is free and works without a wallet.

```sh
node flash-loan/preflight.mjs --asset USDC --amount 10000 --demo
node flash-loan/preflight.mjs --asset USDC --amount 10000
```

The first example is offline. The second reads Base and prints JSON. For a public token or address along your route, [compare three optional reports](https://diamond.btc-intel.workers.dev/quickstart#flash-loan) at 0.10 USDC each. A separate purchase always needs approval. A snapshot cannot predict execution or profit.

## Need another result?

After the free allowance runs out, choose a report below. Each listed report costs **0.10 USDC on Base**. Preview a sample, select **Review price** and check the current quote. Only approve a wallet payment if the product and amount match what you want. An individual report does not refill the plugin’s free allowance.

| Report | What you get |
| --- | --- |
| [Token risk card](https://diamond.btc-intel.workers.dev/checkout?product=token_risk&ref=hermes) | A grade, findings and the on-chain observations behind them |
| [Token contract details](https://diamond.btc-intel.workers.dev/checkout?product=token_check&ref=hermes) | Contract controls such as upgrades, minting, pausing and fees |
| [Bitcoin Market Pulse](https://diamond.btc-intel.workers.dev/checkout?product=pulse&ref=hermes) | Current fee estimates, large transfers and flagged activity over 24 hours |
| [Bitcoin fee estimates](https://diamond.btc-intel.workers.dev/checkout?product=fees&ref=hermes) | Fee rates for different confirmation targets and current mempool conditions |

For automated clients, [read the API guide](https://diamond.btc-intel.workers.dev/quickstart#live-prices). This command checks availability at a 0.10 USDC limit without a wallet or payment.

```sh
curl -q -fsS --max-time 25 'https://diamond.btc-intel.workers.dev/api/offers?product=token_risk&max_usdc=0.10'
```

A response of `no_match` means there is no matching offer under that cap. Stop there. A separate x402 request and explicit spending authorization are required to buy a result.

## How the free plugin behaves

- **Blocks** a buy when Diamond rates the token being bought **critical** risk.
- **Asks you** (Hermes approval gate) when that rating is **high**.
- **Never checks a token being sold**, so it never stops you or your agent getting out of a token.
- Looks only at trading tools: a tool whose name says swap, buy, purchase, trade, snipe, ape, order,
  exchange or convert, or a general agent or command tool whose text asks to trade. Searches, reads,
  quotes, prices and balances are never checked, whatever words they contain.
- Tells buy from sell by the arguments: token fields such as tokenOut, buyToken or outputMint against
  tokenIn, sellToken or inputMint; a side or action of buy or sell; the last token of a swap path; a
  plain to/from pair; or text such as "swap X to Y", "sell X for Y", "buy X" or "buy 100 X worth of Y".
- **When it cannot tell** whether a token is being bought or sold, it never blocks: a critical or high
  rating goes to the approval gate with a message that says the direction is unclear.
- Treats an "unknown" answer (Diamond could not read Base or every pool type within 15 seconds;
  nothing is charged) like an unchecked token: see the setting below.
- Skips WETH and USDC on Base.
- If Diamond hasn't answered within 25 seconds (in all, for one call), the token counts as unchecked.
  This stays under Hermes' 30-second hook limit; if you set `plugins.hook_callback_timeout` lower, raise it.

**What Diamond checks:** contract controls (owner, upgrades, mint, pause, blacklist, fee and limit
functions), a name or symbol copied from a well-known Base token, link or claim text in the name, and
whether the token has a trading market on Uniswap (v2, v3, v4) or Aerodrome. A token with no trading
market at all is rated high or worse.

**What it does not check:** whether the token can actually be sold (honeypots), hidden or changeable
sell taxes, and holder concentration. An allowed call may have been unchecked. The plugin cannot establish whether a token is safe.

**What leaves your machine:** only token addresses, sent one at a time to Diamond's `token_risk`
check. An address is taken only from a field known to name a token (such as tokenOut, buyToken,
outputMint, token, contract, mint or asset), from a swap path, from a plain from/to pair in a call
that has no token field, or from trade wording in free text ("swap X to Y", "buy X"). Fields that
name a wallet or account (recipient, receiver, wallet, taker, owner, account, spender, router,
sender) and any field it does not know are never sent. One case to know: in free text with no trade
phrase (for example "trade 0x… on base"), an address can be sent as an unclear token unless it
follows words such as "wallet", "recipient", "address" or "send it to". No prompts, amounts or
other tool data are sent.

**Free limits.** Each caller can use up to three checks per UTC day. The daily pool of 30 checks is shared by all callers.
**Once the day's free checks are used up (by you or anyone else), a buy goes ahead unchecked by default.**
Set `DIAMOND_GUARD_UNCHECKED=ask` or `block` to change that (`block` still only asks when the
direction is unclear).
The plugin never switches to a paid call.

## Install

```
hermes plugins install labtest669-ai/diamond-pretrade-guard
hermes plugins enable diamond-pretrade-guard
```

Or copy this folder to `~/.hermes/plugins/diamond-pretrade-guard/` and run
`hermes plugins enable diamond-pretrade-guard`.

## Settings (environment variables)

| Variable | Values | Default |
| --- | --- | --- |
| `DIAMOND_GUARD_UNCHECKED` | `pass`, `ask`, `block` | `pass` |
| `DIAMOND_GUARD_ENDPOINT` | Diamond's token_risk URL | Diamond's public URL |

Diamond's verdicts describe on-chain risk indicators, not proof of intent or
safety, and "low" is not a safety rating. [Read the agent reference](https://diamond.btc-intel.workers.dev/llms.txt).
