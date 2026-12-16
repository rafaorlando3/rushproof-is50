"""Local OpenAPI explorer. A documented operation is never permission to run it."""
from datetime import date, timedelta
from html import escape
import json
import logging
from pathlib import Path
import re
from urllib.parse import parse_qs, urlencode
from xml.etree import ElementTree


def generate(source):
    """Build a read-only OpenAPI document from a %CSP.REST class and its UrlMap."""
    dispatch = re.search(r"^Class ([\w.]+) Extends %CSP\.REST\b", source, re.M)
    routes = re.search(r"^XData UrlMap\s*\{\s*(<Routes>.*?</Routes>)\s*\}", source, re.M | re.S)
    if not dispatch or not routes:
        raise ValueError("Expected a REST dispatch class with a UrlMap")
    paths = {}
    for route in ElementTree.fromstring(routes[1]).findall("Route"):
        call = route.get("Call", "")
        block = re.search(r"^/// @openapi\n((?:/// [^\n]*\n)+)ClassMethod " + re.escape(call) + r"\(",
                          source, re.M)
        if not block:
            continue
        url = route.get("Url", "")
        if route.get("Method") != "GET" or not re.fullmatch(r"/[\w/-]+", url) or "/docs"+url in paths:
            raise ValueError("Only unique, literal GET routes are supported")
        operation = json.loads("\n".join(line[4:] for line in block[1].splitlines()))
        if not operation.get("responses"):
            raise ValueError("Missing OpenAPI responses")
        paths["/docs"+url] = {"get":dict(operation, operationId=call)}
    if not paths:
        raise ValueError("No documented GET operation")
    return {"openapi":"3.0.3", "info":{"title": dispatch[1], "version":"1.0.0"}, "paths":paths}


# Independent permission ceiling. A future annotation must not widen the proxy.
EXAMPLES = tuple(dict(sku="PART004", warehouse="LOC-WARE-001", as_of="2026-12-11", ship_by=day)
                 for day in ("2026-12-13", "2026-12-14"))


def from_dispatch(source):
    return checked_spec(generate(source))


def checked_spec(spec):
    if list(spec["paths"]) != ["/docs/lot"]:
        raise ValueError("Expected just the lot operation")
    params = spec["paths"]["/docs/lot"]["get"]["parameters"]
    if len(params) != 4 or {p["name"] for p in params} != set(EXAMPLES[0]):
        raise ValueError("Unexpected lot parameters")
    for p in params:
        values = list(dict.fromkeys(case[p["name"]] for case in EXAMPLES))
        if (p["in"] != "query" or p["required"] is not True or p["schema"]["enum"] != values
                or p["example"] != values[0]):
            raise ValueError("Documentation differs from permitted examples")
    return spec


def catalog(root=None):
    """Discover annotated dispatch sources in this app, never a live namespace."""
    folder = root or Path(__file__).resolve().parents[1] / "sco" / "iris"
    result = {}
    for path in sorted(folder.glob("*.cls")):
        if path.is_symlink():
            continue
        try:
            text = path.read_text(encoding="utf-8")
            if "/// @openapi" not in text or "Extends %CSP.REST" not in text:
                continue
            spec = generate(text)
            name = spec["info"]["title"]
            if name == "RushProof.LotREST" and path.name != "RushProof.LotREST.cls":
                raise ValueError("Reserved lot dispatch name")
            if name in result:
                raise ValueError("Duplicate dispatch class")
            preview(spec, "")
        except (OSError, KeyError, TypeError, ValueError, ElementTree.ParseError,
                IndexError, AttributeError) as exc:
            logging.warning("Skipping invalid REST documentation in %s (%s)", path.name, type(exc).__name__)
            continue
        result[name] = spec
    return result


def preview(spec, query):
    """Build a GET request locally. No dynamic forwarding to private routes."""
    fields = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=32)
    name = escape(spec["info"]["title"])
    content = ['<!doctype html><html lang="en"><meta charset="utf-8">',
               '<meta name="viewport" content="width=device-width,initial-scale=1">',
               '<link rel="stylesheet" href="/lot-docs.css">',
               f'<title>{name}</title><main class="ld-main"><h1>{name}</h1>',
               '<p>Request preview only. Nothing is sent to SCO.</p>',
               f'<a href="/docs/classes/{name}/openapi.json">OpenAPI JSON</a>']
    chosen = fields.pop("operation", [])
    if chosen and (len(chosen) != 1 or chosen[0] not in spec["paths"]):
        raise ValueError("Unknown operation")
    for path, route in spec["paths"].items():
        call = route["get"]
        content += ['<form class="ld-card" method="get">',
                    f'<h2>{escape(call.get("summary", call["operationId"]))}</h2>',
                    f'<input type="hidden" name="operation" value="{escape(path)}">']
        values = {}
        for param in call.get("parameters", []):
            key = param["name"]
            options = param["schema"].get("enum", [param.get("example")])
            if (param["in"] != "query" or key == "operation" or not isinstance(options, list) or not options or
                    not all(isinstance(item, str) for item in options)):
                raise ValueError("Expected string examples")
            selection = fields.get(key, [param.get("example", options[0])]) if not chosen or chosen == [path] else [options[0]]
            if len(selection) != 1 or selection[0] not in options:
                raise ValueError("Unknown example")
            values[key] = selection[0]
            content.append(f'<label>{escape(key)} <select name="{escape(key)}">')
            for option in options:
                selected = " selected" if option == selection[0] else ""
                content.append(f'<option{selected}>{escape(option)}</option>')
            content.append('</select></label> ')
        if (not chosen or chosen == [path]) and fields.keys() - values.keys():
            raise ValueError("Unknown query parameter")
        content += ['<button type="submit">Preview GET</button>',
                    f'<p class="ld-call"><code>GET {escape(path.removeprefix("/docs"))}?{escape(urlencode(values))}</code></p>',
                    '</form>']
    return "".join(content) + '</main></html>'


def resolve(spec, query):
    params = spec["paths"]["/docs/lot"]["get"]["parameters"]
    selection = {key:values[0] for key, values in query.items() if len(values) == 1}
    if (len(query) != len(selection) or selection not in EXAMPLES or
            any(selection[p["name"]] not in p["schema"]["enum"] for p in params)):
        raise ValueError("Use one documented example")
    return selection


def validate_reply(query, reply):
    fields = {"status", "lot_id", "expires_on", "quantity", "cutoff_exclusive"}
    if (not isinstance(reply, dict) or set(reply) != set(query) | fields
            or any(reply[k] != v for k,v in query.items())):
        raise ValueError("Unexpected SCO reply")
    cutoff = date.fromisoformat(query["ship_by"]) + timedelta(days=21)
    if reply["cutoff_exclusive"] != cutoff.isoformat():
        raise ValueError("Unexpected expiry boundary")
    if reply["status"] == "no_eligible_lot":
        if any(reply[k] is not None for k in ("lot_id","quantity","expires_on")):
            raise ValueError("Inconsistent absence")
        return
    expiry, qty, uid = reply["expires_on"], reply["quantity"], reply["lot_id"]
    if (reply["status"] != "eligible" or not isinstance(uid, str) or not uid.strip()
            or not isinstance(expiry, str) or date.fromisoformat(expiry).isoformat() != expiry
            or date.fromisoformat(expiry) <= cutoff or type(qty) not in (int, float)
            # PART004 is counted in Each. JSON 50 and 50.0 denote the same count.
            or not 0 < qty <= 2**53 - 1 or int(qty) != qty):
        raise ValueError("Invalid lot or expiry")
