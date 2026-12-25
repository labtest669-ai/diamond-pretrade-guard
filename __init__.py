"""Diamond pre-trade guard for Hermes Agent: registration only."""
from .guard import pre_tool_call


def register(ctx):
    """Hermes calls this once at load time; the guard runs before every tool call."""
    ctx.register_hook("pre_tool_call", pre_tool_call)
