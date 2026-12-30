# Diamond Flash Loan Preflight

Check whether a proposed single-asset Aave V3 flash loan fits a recent Base reserve snapshot. Get the available liquidity ceiling, estimated premium and repayment in one JSON response. Optionally check the price of one Diamond report for a public token or address used along the route.

**The preflight is free.** A separate report costs **0.10 USDC on Base** if you approve a purchase. This tool never signs, pays, borrows or trades. It needs no wallet, API key or external package.

## Run a check

Use Node.js 22 or later from this directory. Review the source before running it.

```sh
node preflight.mjs --asset USDC --amount 10000 --demo
node preflight.mjs --asset USDC --amount 10000
node preflight.mjs --asset WETH --amount 1
node preflight.mjs --asset cbBTC --amount 0.1
```

The first command uses a fixed offline example. The next three read Base. Use positive decimal strings in whole-token units, with at most 6 decimals for USDC, 18 for WETH or 8 for cbBTC. Use cbBTC with that exact capitalization.

The demo sets the liquidity ceiling to 20,000 USDC and the premium to five basis points. A request for 10,000 USDC produces this excerpt.

```json
{
  "mode": "demo",
  "status": "demo",
  "asset": "USDC",
  "amount": "10000",
  "liquidity_ceiling": "20000",
  "premium_bps": 5,
  "premium_estimate": "5",
  "repayment_estimate": "10005",
  "repayment_atomic": "10005000000",
  "spent_usdc": "0",
  "execution_allowed": false
}
```

## Get a quote for one report

Use the public address of the asset or counterparty you actually want to check. The example below uses Wrapped Ether on Base as the subject of the contract report. The amount and borrowed asset stay separate from the target.

```sh
node preflight.mjs --asset USDC --amount 10000 --quote token_check --target 0x4200000000000000000000000000000000000006
```

| Report | When to use it | Browser checkout |
| --- | --- | --- |
| `token_check` | Inspect upgrade, mint, fee and pause controls of a Base token. | [Token controls](https://diamond.btc-intel.workers.dev/checkout?product=token_check&ref=flashloan) |
| `evm_screen` | Check a public address against the screened sanctions list. A match needs review. | [Address screening](https://diamond.btc-intel.workers.dev/checkout?product=evm_screen&ref=flashloan) |
| `token_risk` | Review a Base token’s market activity, risk indicators and evidence. | [Token risk](https://diamond.btc-intel.workers.dev/checkout?product=token_risk&ref=flashloan) |

Each paid report costs 0.10 USDC. Limited free checks are available in the browser for the two token reports. Use the chosen report only once. Never turn a free check into an automatic purchase.

The client asks for an unsigned HTTP 402 quote only when the reserve passes its checks. It checks the resource, exact scheme, Base network, native USDC contract, current public merchant recipient and exactly 100000 atomic USDC units. A mismatch stops the request. The response contains a URL for the selected report. A quote alone delivers no report.

For a purchase, agree on the input, product, recipient and maximum spend. Refresh the terms independently in an authorized x402 client. Never infer payment or delivery from a quote. If delivery is uncertain, reconcile the original payment before proceeding. [Diamond’s buyer guide](https://diamond.btc-intel.workers.dev/quickstart#flash-loan) explains checkout.

## Interpret the JSON

| Exit | Result | Action |
| --- | --- | --- |
| 0 | `demo` | Synthetic illustration only. |
| 0 | `within_snapshot_limits` | Review the named block and separate execution risks. A requested quote must also say `quote_only`. |
| 1 | `unknown` | Stop. Check input, RPC health and system time. |
| 2 | `blocked` | Stop. Inspect `reasons` and `shortfall`. No seller request was made. |
| 3 | `report.status=unavailable` | Stop. No verified offer was received. A delayed check can also make the snapshot stale. |

An error, missing data or a stale snapshot is inconclusive. Always read both status fields when requesting a report. Never treat any output as authorization to borrow, swap or transfer funds.

## How the calculation works

The client verifies chain 8453, pool, reserve token and precision. It reads the active, paused and flash-enabled flags and current premium at one block. It checks that block again for a changed hash, inconsistent timestamp or age above 30 seconds. A lagging RPC can be retried twice at the same block height. Seller calls are never retried.

The liquidity ceiling is the smallest of the underlying balance held by the aToken, the pool’s virtual balance and aToken supply. The premium rounds up to the nearest atomic unit. Repayment is principal plus premium, all expressed in the borrowed token. Gas, slippage, other fees, receiver logic and future state changes are excluded. A route can still fail or lose money.

By default the tool uses the rate-limited public Base endpoint. For frequent use, configure a trusted, batch-capable HTTPS endpoint in `BASE_RPC_URL`. Keep credentials out of command lines and logs. The RPC sees the chosen reserve and public reads. It never receives the requested amount or route target. Diamond receives the report ID and public address only if a quote is requested. URLs can be logged. Never supply a private key, seed, signed transaction or private route.

## Validate and integrate

Run `node --test preflight.test.mjs` for offline tests. Use [manifest.json](manifest.json) to discover allowed inputs, outcomes and report prices. The module exports `preflight({asset, amount, product, target})` for local integration. Pass `amount` as a string and omit both optional properties unless a specific quote is wanted. Catch exceptions and stop on unavailable data.

### Protocol references

- [Aave flash loans](https://aave.com/docs/aave-v3/guides/flash-loans) and [Base reserve addresses](https://github.com/aave-dao/aave-address-book/blob/6959f9df029db21c0ba7c087279a22c35125e6ca/src/AaveV3Base.sol)
- [Aave validation](https://github.com/aave-dao/aave-v3-origin/blob/86f4239f036fc63919038e353bdbc8d8121f8b4f/src/contracts/protocol/libraries/logic/ValidationLogic.sol) and [fee rounding](https://github.com/aave-dao/aave-v3-origin/blob/86f4239f036fc63919038e353bdbc8d8121f8b4f/src/contracts/protocol/libraries/logic/FlashLoanLogic.sol)
- [Base network information](https://docs.base.org/get-started/connect-to-base)
