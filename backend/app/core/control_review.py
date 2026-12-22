"""Read-only review of configured targets. Enforcement always lives in ActionService."""
from __future__ import annotations

import ast
import inspect
import textwrap
import tokenize
from functools import lru_cache
from typing import Any, Callable


@lru_cache(maxsize=128)
def rule_targets(fn: Callable[..., Any]) -> tuple[frozenset[tuple[str, str]], frozenset[str]]:
    """Find literal and module-constant targets without executing a Python rule."""
    actions: set[tuple[str, str]] = set()
    scenes: set[str] = set()
    try:
        tree = ast.parse(textwrap.dedent(inspect.getsource(fn)))
    except (TypeError, OSError, SyntaxError, tokenize.TokenError, ValueError, RecursionError):
        # The file may have changed or be midway through a save since the
        # engine loaded it. Losing annotations must not break the rule list.
        return frozenset(), frozenset()

    def literal(node: ast.expr) -> str | None:
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return node.value
        if isinstance(node, ast.Name):
            value = fn.__globals__.get(node.id)
            if isinstance(value, str):
                return value
        return None

    # A common pattern is `lamp = ctx.devices[ALIAS]` followed by
    # `await lamp.turn_on()`. Ignore ambiguous reassignments.
    bindings: dict[str, str] = {}
    writes: dict[str, int] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Store):
            writes[node.id] = writes.get(node.id, 0) + 1
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            value = node.value
            if (isinstance(value, ast.Subscript) and isinstance(value.value, ast.Attribute)
                    and value.value.attr == "devices" and (alias := literal(value.slice))):
                bindings[node.targets[0].id] = alias

    for call in ast.walk(tree):
        if not isinstance(call, ast.Call) or not isinstance(call.func, ast.Attribute):
            continue
        owner, method = call.func.value, call.func.attr
        if isinstance(owner, ast.Subscript) and isinstance(owner.value, ast.Attribute) and owner.value.attr == "devices":
            if alias := literal(owner.slice):
                actions.add((alias, method))
        elif isinstance(owner, ast.Name) and owner.id in bindings and writes[owner.id] == 1:
            actions.add((bindings[owner.id], method))
        elif method == "act" and len(call.args) >= 2:
            if (alias := literal(call.args[0])) and (action := literal(call.args[1])):
                actions.add((alias, action))
        elif method == "run" and isinstance(owner, ast.Attribute) and owner.attr == "scenes" and call.args:
            if scene := literal(call.args[0]):
                scenes.add(scene)
    return frozenset(actions), frozenset(scenes)


def power_conflicts(services: Any) -> list[str]:
    """Surface old DB entries and static rule references without rewriting any of them."""
    blocked = services.mapper.requires_power_confirmation
    warnings = []
    unsafe_scenes = set()
    for scene in services.scenes:
        for action in scene.actions:
            if blocked(action.device, action.action):
                unsafe_scenes.add(scene.id)
                warnings.append(f"场景「{scene.name}」包含受保护设备 {action.device} 的断电操作")
    for schedule in services.schedules.list():
        for phase, target in (("开始", schedule["then"]), ("结束", (schedule["until"] or {}).get("then"))):
            if target and (target.get("scene") in unsafe_scenes or blocked(target.get("device"), target.get("action"))):
                warnings.append(f"定时「{schedule['name']}」的{phase}动作涉及受保护设备，已阻止执行")
    if services.automations:
        for rt in services.automations.runtimes.values():
            if rt.rule.hidden:
                continue
            actions, scenes = rule_targets(rt.rule.fn)
            if scenes & unsafe_scenes or any(blocked(alias, action) for alias, action in actions):
                warnings.append(f"规则「{rt.rule.name}」可能触发受保护设备断电，请检查规则")
    return warnings
