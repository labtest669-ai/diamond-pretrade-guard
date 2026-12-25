"""Before a buy, check the Base token being bought with Diamond; stop a buy rated critical, ask on high.

Diamond does not detect honeypots or hidden sell taxes, so a pass is not a safety check.

What it sends: only token addresses, one per check, to Diamond's token_risk check with the free
trial flag. An address is taken only from a field known to name a token (tokenOut, buyToken,
outputMint, token, contract, mint, asset and similar), a swap path, a plain from/to pair in a call
with no token-named field, or trade wording in free text. Fields naming a wallet or account
(recipient, receiver, wallet, taker, owner, account, spender, router, sender) and every unknown
field are never sent. Free text with no trade phrase may still yield an address, unless it follows
words such as "wallet", "recipient", "address" or "send it to". No prompts or amounts are sent.
Which calls it looks at:
  * only trading tools: a tool whose name says swap, buy, purchase, trade, snipe, ape,
    order, exchange or convert, or a general agent/command tool whose text asks to trade.
    A search, read, quote, price or balance tool is never checked, whatever its text says.
  * only the token being bought. The direction comes from the arguments (tokenOut/buyToken/
    outputMint fields against tokenIn/sellToken/inputMint fields, a side or action of buy or
    sell, a swap path, a plain to/from pair, or text like "swap X to Y", "sell X for Y",
    "buy X", "buy 100 X worth of Y"). A token being sold is never checked, so the guard never
    stops anyone getting out of a token.
  * when it cannot tell whether a token is bought or sold, it never blocks: a critical or
    high rating goes to Hermes' approval gate with a message that says the direction is unclear.
What it does with the answer for a token being bought:
  * critical verdict  -> block the tool call
  * high verdict      -> send the call to Hermes' human approval gate
  * anything else     -> let the call run
  * "unknown" or no answer (Base not read in time, free checks used up, timeout,
    error) -> "unchecked", handled by DIAMOND_GUARD_UNCHECKED: pass (default), ask, or block
    (block becomes ask when the direction is unclear).
If Diamond has not answered within 25 seconds in all for one call, the remaining tokens count as
unchecked; this stays under Hermes' 30-second hook limit (raise plugins.hook_callback_timeout if
it was set lower). Well-known majors (WETH, USDC on Base) are skipped. Free edition: holds no
wallet key and has no payment code.
"""
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

VERSION = "1.0.0"
ENDPOINT = os.environ.get("DIAMOND_GUARD_ENDPOINT",
                          "https://diamond.btc-intel.workers.dev/api/x402/token_risk")
TIMEOUT_SECONDS = 20   # v28 check reads more pool types; allow for the public path
TOTAL_BUDGET_SECONDS = 25   # all checks in one call; stays under Hermes' 30 s hook limit
MAX_TOKENS_PER_CALL = 3
CACHE_SECONDS = 600
# Addresses from issuers' own pages (Base docs; Circle).
MAJORS = {"0x4200000000000000000000000000000000000006",
          "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"}
_ADDR = re.compile(r"0x[0-9a-fA-F]{40}\b")
_OTHER_CHAINS = re.compile(r"\b(ethereum|mainnet|solana|arbitrum|optimism|polygon|bsc|bnb|"
                           r"avalanche|tron|celo)\b", re.I)
# Tool names: a trading tool, a read-only tool, or a general tool that takes instructions.
_TRADE_TOOL = {"swap", "buy", "purchase", "trade", "snipe", "ape", "order", "exchange", "convert", "sell"}
_READ_TOOL = {"search", "read", "get", "fetch", "quote", "quotes", "price", "prices", "balance", "balances",
              "lookup", "query", "info", "browse", "web", "view", "list", "history", "check", "research",
              "analyze", "analyse", "analysis", "scan", "explain", "estimate", "simulate", "preview",
              "rate", "rates", "status", "track", "tracking", "receipt", "allowance", "holdings",
              "portfolio", "chart", "stats", "details", "describe", "show", "find", "lookup", "verify"}
_GENERAL_TOOL = {"execute", "run", "command", "agent", "prompt", "chat", "bankr", "act", "perform",
                 "instruct", "do", "task", "terminal", "shell"}
_TRADE_WORDS = re.compile(r"\b(swap|buy|purchase|trade|snipe|ape|sell|exchange|convert)\b", re.I)
# Argument names, compared without "_", "-", spaces and case. Only fields known to name a token are
# ever sent to Diamond; any other field (recipient, wallet, taker, owner, router, ...) never is.
_BUY_TOKEN_KEYS = {"totoken", "tokento", "tokenout", "outtoken", "outputtoken", "outputmint", "buytoken",
                   "tokenbuy", "desttoken", "destinationtoken", "targettoken", "receivetoken", "toasset",
                   "buyasset", "tomint", "outputasset", "outasset", "totokenaddress", "tokenoutaddress",
                   "buytokenaddress", "outputtokenaddress", "tokentobuy", "boughttoken"}
_SELL_TOKEN_KEYS = {"fromtoken", "tokenfrom", "tokenin", "intoken", "inputtoken", "inputmint", "selltoken",
                    "tokensell", "srctoken", "sourcetoken", "paytoken", "fromasset", "sellasset", "frommint",
                    "inputasset", "inasset", "fromtokenaddress", "tokeninaddress", "selltokenaddress",
                    "inputtokenaddress", "tokentosell", "soldtoken"}
_GENERIC_TOKEN_KEYS = {"token", "tokenaddress", "contract", "contractaddress", "tokencontract", "mint", "asset",
                       "ca", "coin"}
# Plain names count only as a from/to pair in a call that has no token-named field.
_PLAIN_BUY = {"to", "destination", "dest", "target", "output", "out", "buy"}
_PLAIN_SELL = {"from", "source", "src", "input", "in", "sell"}
_PATH_KEYS = {"path", "route"}
_TEXT_KEYS = {"prompt", "command", "instruction", "instructions", "text", "message", "query", "request",
              "task", "cmd", "input", "content", "goal"}
_SIDE_KEYS = {"side", "action", "direction", "type", "ordertype", "tradetype", "op"}
_AMOUNT = (r"(?:(?:all|half|some|my|of|the|max)\s+)*"
           r"(?:[$]?\d[\d.,]*%?\s+(?:[A-Za-z]{2,10}\s+)?(?:worth\s+)?(?:of\s+)?(?:my\s+)?)?")
_SWAP_TEXT = re.compile(r"\b(?:swap|trade|exchange|convert)\s+" + _AMOUNT + r"(\S+)\s+(?:to|for|into)\s+"
                        + _AMOUNT + r"(\S+)", re.I)
_SELL_TEXT = re.compile(r"\bsell\s+" + _AMOUNT + r"(\S+)(?:\s+(?:for|to|into)\s+" + _AMOUNT + r"(\S+))?", re.I)
_BUY_TEXT = re.compile(r"\b(?:buy|purchase|snipe|ape\s+into|ape)\s+" + _AMOUNT + r"(\S+)", re.I)
_BUY_WORTH_TEXT = re.compile(r"\b(?:buy|purchase)\s+[$]?\d[\d.,]*\s+(\S+)\s+worth\s+of\s+(\S+)", re.I)
_WALLET_LEAD = re.compile(r"(?:wallet|recipient|receiver|address|account|send(?:\s+it)?\s+to|to\s+my|"
                          r"from\s+my|owner|taker|beneficiary)\W*(?:\w+\W+){0,2}$", re.I)
_cache = {}
_OPENER = urllib.request.urlopen
_CLOCK = time.monotonic


def _norm(key):
    return re.sub(r"[_\-\s]", "", str(key)).lower()


def _addrs(text):
    return [m.lower() for m in _ADDR.findall(str(text or ""))]


def _flatten(obj, key="", out=None):
    """(argument name, value) pairs for every string or number in the arguments, nested ones too."""
    out = [] if out is None else out
    if isinstance(obj, dict):
        for k, v in obj.items():
            _flatten(v, _norm(k), out)
    elif isinstance(obj, (list, tuple)):
        if key in _PATH_KEYS and obj:
            out.append(("path_last", str(obj[-1])))
            for v in obj[:-1]:
                out.append(("path_rest", str(v)))
        else:
            for v in obj:
                _flatten(v, key, out)
    elif obj is not None:
        out.append((key, str(obj)))
    return out


def _name_words(tool_name):
    """swapExactTokens, swap_tokens and bankr-agent -> lower-case words."""
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", tool_name or "")
    return {w.lower() for w in re.split(r"[^A-Za-z0-9]+", spaced) if w}


def is_trading_call(tool_name, args):
    """True only for a trading tool, or a general instruction tool whose text asks to trade."""
    words = _name_words(tool_name)
    if words & _READ_TOOL:
        return False
    if words & _TRADE_TOOL:
        return True
    if words & _GENERAL_TOOL:
        text = " ".join(v for _, v in _flatten(args or {}))
        return bool(_TRADE_WORDS.search(text))
    return False


def _text_tokens(text):
    """(bought, sold, unclear) addresses from free text such as a prompt or a command."""
    bought, sold = [], set()
    for m in _BUY_WORTH_TEXT.finditer(text):      # "buy 100 A worth of B" buys B
        sold.update(_addrs(m.group(1))); bought += _addrs(m.group(2))
    for m in _SWAP_TEXT.finditer(text):
        sold.update(_addrs(m.group(1))); bought += _addrs(m.group(2))
    for m in _SELL_TEXT.finditer(text):
        sold.update(_addrs(m.group(1))); bought += _addrs(m.group(2) or "")
    for m in _BUY_TEXT.finditer(text):
        bought += [a for a in _addrs(m.group(1)) if a not in sold]
    if bought or sold:
        return bought, sold, []   # a trade phrase matched: every other address is ignored
    unclear = []
    for m in _ADDR.finditer(text):
        if not _WALLET_LEAD.search(text[:m.start()][-40:]):
            unclear.append(m.group(0).lower())
    return [], set(), unclear


def tokens_by_direction(tool_name, args):
    """Split the Base token addresses in a trading call into (bought, unclear). Sold ones are dropped.

    Only fields known to name a token, a swap path, a plain from/to pair (when no field names a token)
    and trade wording in free text are read. Any other field is never sent."""
    pairs = _flatten(args or {})
    whole = " ".join([tool_name or ""] + [v for _, v in pairs])
    if _OTHER_CHAINS.search(whole) and not re.search(r"\bbase\b|8453", whole, re.I):
        return [], []  # Diamond's token_risk covers Base only
    words = _name_words(tool_name)
    side = None
    for k, v in pairs:
        if k in _SIDE_KEYS and str(v).strip().lower() in ("buy", "sell", "long", "short"):
            side = "buy" if str(v).strip().lower() in ("buy", "long") else "sell"
    if side is None and "sell" in words and not words & {"buy", "purchase", "swap", "trade"}:
        side = "sell"
    elif side is None and words & {"buy", "purchase", "snipe", "ape"} and "sell" not in words:
        side = "buy"
    keys = {k for k, _ in pairs}
    named = keys & (_BUY_TOKEN_KEYS | _SELL_TOKEN_KEYS | _GENERIC_TOKEN_KEYS | {"path_last", "path_rest"})
    plain_pair = not named and keys & _PLAIN_BUY and keys & _PLAIN_SELL
    bought, sold, unclear = [], set(), []
    for k, v in pairs:
        found = _addrs(v)
        if not found:
            continue
        if k in _BUY_TOKEN_KEYS or k == "path_last" or (plain_pair and k in _PLAIN_BUY):
            bought += found
        elif k in _SELL_TOKEN_KEYS or k == "path_rest" or (plain_pair and k in _PLAIN_SELL):
            sold.update(found)
        elif k in _GENERIC_TOKEN_KEYS:
            if side == "buy":
                bought += found
            elif side == "sell":
                sold.update(found)
            else:
                unclear += found
        elif k in _TEXT_KEYS or (k == "" and " " in v.strip()):
            b, s_, u = _text_tokens(v)
            bought += b; sold.update(s_); unclear += u
        # any other field (recipient, wallet, taker, owner, router, to-address, ...) is never sent

    def clean(seq, skip=()):
        seen, out = set(), []
        for a in seq:
            if a in MAJORS or a in seen or a in skip:
                continue
            seen.add(a); out.append(a)
        return out
    bought = clean(bought, sold)
    unclear = clean(unclear, set(bought) | sold)
    return bought[:MAX_TOKENS_PER_CALL], unclear[:MAX_TOKENS_PER_CALL]


def check_token(address, opener=None, clock=time.time, timeout=None):
    """Ask Diamond about one token. Returns a verdict string or "unchecked"."""
    opener = opener or _OPENER
    hit = _cache.get(address)
    if hit and clock() - hit[1] < CACHE_SECONDS:
        return hit[0]
    url = ENDPOINT + "?" + urllib.parse.urlencode({"token": address, "trial": "1"})
    if not url.startswith("https://"):
        return "unchecked"
    req = urllib.request.Request(url, headers={"User-Agent": f"diamond-pretrade-guard/{VERSION}",
                                               "Accept": "application/json",
                                               "X-Diamond-Trial": "1"})
    try:
        with opener(req, timeout=TIMEOUT_SECONDS if timeout is None else timeout) as resp:
            if resp.status != 200:
                return "unchecked"
            body = json.loads(resp.read(200_000).decode("utf-8"))
    except (urllib.error.URLError, OSError, ValueError):
        return "unchecked"
    verdict = body.get("verdict") if isinstance(body, dict) else None
    if verdict not in ("low", "medium", "high", "critical", "unknown", "not_a_contract"):
        return "unchecked"
    _cache[address] = (verdict, clock())
    return verdict


def decide(bought, unclear=None, unchecked_mode=None):
    """Turn verdicts into a Hermes hook directive, or None to allow.

    bought: {address: verdict} for tokens being bought; unclear: the same for tokens whose
    direction could not be told. Unclear tokens are never blocked, only sent for approval."""
    unclear = unclear or {}
    mode = (unchecked_mode or os.environ.get("DIAMOND_GUARD_UNCHECKED", "pass")).lower()
    bad = [a for a, v in bought.items() if v == "critical"]
    if bad:
        return {"action": "block",
                "message": f"Diamond rates {', '.join(bad)} critical risk on Base. Buy blocked."}
    risky = [a for a, v in bought.items() if v == "high"]
    if risky:
        return {"action": "approve",
                "message": f"Diamond rates {', '.join(risky)} high risk on Base. Approve the buy?"}
    doubt = [f"{a} ({v})" for a, v in unclear.items() if v in ("critical", "high")]
    if doubt:
        return {"action": "approve",
                "message": (f"Diamond rates {', '.join(doubt)} risk on Base. This guard cannot tell "
                            "whether this call buys or sells it. Approve the call?")}
    if any(v in ("unchecked", "unknown") for v in bought.values()):
        if mode == "block":
            return {"action": "block", "message": "Token could not be checked; buy blocked by settings."}
        if mode == "ask":
            return {"action": "approve", "message": "Token could not be checked. Approve the buy?"}
    if mode in ("block", "ask") and any(v in ("unchecked", "unknown") for v in unclear.values()):
        return {"action": "approve", "message": ("A token in this call could not be checked, and this guard "
                                                 "cannot tell whether the call buys or sells it. Approve the call?")}
    return None


def pre_tool_call(tool_name=None, args=None, task_id=None, **kwargs):
    """Hermes pre_tool_call hook. Never raises; returns a directive or None."""
    try:
        if not is_trading_call(tool_name or "", args or {}):
            return None
        bought, unclear = tokens_by_direction(tool_name or "", args or {})
        if not bought and not unclear:
            return None
        deadline = _CLOCK() + TOTAL_BUDGET_SECONDS

        def within_budget(token):
            hit = _cache.get(token)
            if hit and time.time() - hit[1] < CACHE_SECONDS:
                return hit[0]
            left = deadline - _CLOCK()
            if left <= 0.5:
                return "unchecked"   # budget used up: no request, counts as unchecked
            return check_token(token, timeout=min(TIMEOUT_SECONDS, left))
        verdicts = {t: within_budget(t) for t in bought}
        return decide(verdicts, {t: within_budget(t) for t in unclear})
    except Exception:  # a guard bug must never break the agent
        return None
