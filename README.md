# Diamond pre-trade guard (Hermes Agent plugin)

Checks the Base token your agent is about to buy with Diamond.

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
sell taxes, and holder concentration. A buy that this plugin lets through has **not** been shown to be
safe; it only had no critical or high finding in the checks above.

**What leaves your machine:** only token addresses, sent one at a time to Diamond's `token_risk`
check. An address is taken only from a field known to name a token (such as tokenOut, buyToken,
outputMint, token, contract, mint or asset), from a swap path, from a plain from/to pair in a call
that has no token field, or from trade wording in free text ("swap X to Y", "buy X"). Fields that
name a wallet or account (recipient, receiver, wallet, taker, owner, account, spender, router,
sender) and any field it does not know are never sent. One case to know: in free text with no trade
phrase (for example "trade 0x… on base"), an address can be sent as an unclear token unless it
follows words such as "wallet", "recipient", "address" or "send it to". No prompts, amounts or
other tool data are sent.

**Cost:** free. It uses Diamond's daily free checks: 30 a day, shared by everyone who uses them.
**Once the day's free checks are used up (by you or anyone else), a buy goes ahead unchecked by default.**
Set `DIAMOND_GUARD_UNCHECKED=ask` or `block` to change that (`block` still only asks when the
direction is unclear).
This edition holds no wallet key and contains no payment code.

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
safety, and "low" is not a safety rating. Full paid checks: https://diamond.btc-intel.workers.dev/llms.txt
