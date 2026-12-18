"""Record the AI layer of Sam's Monday once: checked AI text, ready messages and the Cedar narration.

For every language (en, pt-BR, es, zh-Hans) this writes into judge-demo/:
  receipts/sam-ai.json          the AI texts, the number check of each text, and the audio manifest
  audio/sam-monday-<lang>.m4a   the Cedar narration of the four cards and the decision (AAC, or WAV without ffmpeg)

Numbers guard: every number in an AI text must be one of the numbers verified in receipts/sam-monday.json. A text
with any other number is regenerated once with the reason, and then replaced by the fixed text (source "rule").
Nothing is invented silently: each text says whether it came from the model or the rule, and each number names its
source. The demo and the Docker install only play these files, so visitors never need a key.

  SCO_TRIAGE_OPENAI_API_KEY=… SCO_SUMMARY_OPENAI_API_KEY=… python3 -m scripts.record_sam_ai
  python3 -m scripts.record_sam_ai --dry-run      # no network: rule texts, narration scripts and checks only
"""
from __future__ import annotations

import argparse
from datetime import date, datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
DATA = ROOT / "judge-demo" / "receipts" / "sam-monday.json"
OUT = ROOT / "judge-demo" / "receipts" / "sam-ai.json"
AUDIO = ROOT / "judge-demo" / "audio"
OPERATOR = ROOT / "operator"  # the Docker install serves the same files (scripts/serve_triage.py)
LOCALES = ("en", "pt-BR", "es", "zh-Hans")
LOCALE_NAMES = {"en": "English", "pt-BR": "Brazilian Portuguese", "es": "Spanish", "zh-Hans": "Simplified Chinese"}
TEXT_KEY = "SCO_TRIAGE_OPENAI_API_KEY"
TEXT_MODEL = "gpt-4.1-mini"
VOICE = "cedar"
NUMBER = re.compile(r"\d[\d,.]*")


class Refused(ValueError):
    pass


# ---------------------------------------------------------------- verified numbers

def verified_numbers(d):
    """Every number a text may use: value -> {"key", "source"}. key names the kind of fact (the screen labels it in
    its language; dates carry kind "date"), source says where it comes from. The first meaning of a value wins."""
    c, p, k, dec = d["call"], d["pack"], d["check"], d["decide"]
    pct = lambda a, b: round(100 * a / b)
    table = {}

    def put(value, key, source):
        table.setdefault(value, {"key": key, "source": source})

    put(c["on_time"], "supplier_on_time", f"{c['supplier']} deliveries on time (SCO supplier KPI)")
    put(c["delivered"], "supplier_delivered", f"{c['supplier']} deliveries counted (SCO supplier KPI)")
    put(pct(c["on_time"], c["delivered"]), "supplier_pct", f"{c['supplier']} on-time percent")
    put(c["all_on_time"], "all_on_time", "all deliveries on time (SCO supplier KPI)")
    put(c["all_delivered"], "all_delivered", "all deliveries counted (SCO supplier KPI)")
    put(pct(c["all_on_time"], c["all_delivered"]), "all_pct", "all suppliers on-time percent")
    put(c["truck"]["units"], "truck_units", f"{c['truck']['sku']} units on the {c['supplier']} truck (SCO shipment)")
    put(p["from"]["days_left"], "lot_days", f"days left on lot {p['from']['id']} (SCO lot API)")
    put(p["to"]["days_left"], "lot_days", f"days left on lot {p['to']['id']} (SCO lot API)")
    put(p["rule_days"], "rule_days", "minimum days left to ship (contest rule)")
    put(k["threshold_pct"], "humidity_pct", "outdoor humidity threshold, percent (SCO weather issue)")
    put(k["window_minutes"], "humidity_minutes", "minutes above the threshold (SCO weather issue)")
    put(dec["open_orders"], "open_orders", "open orders in the SCO snapshot")
    put(len(dec["waiting"]), "waiting", "earlier orders that would wait")
    if c.get("backup"):
        b = c["backup"]
        put(pct(b["on_time"], b["delivered"]), "backup_pct", f"{b['supplier']} on-time percent")
    for o in dec["options"]:
        put(o["orders"], f"option{o['option']}", f"orders that ship complete with option {o['option']} (SCO issue scenario)")
        if o.get("gain"):
            put(o["gain"], "gain", "more orders with the RushProof plan")
    week, horizon = dec.get("week"), dec.get("horizon")
    if week:
        put(week["plan"], "week_plan", f"orders due by {week['end']} that ship with the RushProof plan")
        put(week["fefo"], "week_fefo", f"orders due by {week['end']} that ship with FEFO")
        put(week["orders"], "week_orders", f"orders due {week['start']} to {week['end']}")
    for w in dec["waiting"]:
        put(date.fromisoformat(w["ship_by"]).day, "date", f"{w['store']} ship-by day ({w['ship_by']})")
        put(w["baskets"], "baskets", f"baskets in the {w['store']} order")
    if week:
        put(date.fromisoformat(week["end"]).day, "date", f"week end {week['end']}")
    if horizon:
        end = date.fromisoformat(horizon["end"])
        put(end.day, "date", f"last committed ship date {horizon['end']}")
        put(end.month, "date", f"month of {horizon['end']}")
    monday = date.fromisoformat(d["monday"])
    put(monday.day, "date", f"Monday {d['monday']}")
    put(date.fromisoformat(p["day"]).day, "date", f"lot switch day {p['day']}")
    put(monday.month, "date", "month (December)")
    for year in (2026, 2027):
        put(year, "date", "calendar year")
    return table


def numbers_in(text):
    out = []
    for raw in NUMBER.findall(text):
        clean = raw.rstrip(".,")
        if re.fullmatch(r"\d{1,3}(,\d{3})+", clean):
            clean = clean.replace(",", "")
        clean = clean.replace(",", ".")
        try:
            value = float(clean)
        except ValueError:
            continue
        out.append(int(value) if value.is_integer() else value)
    return out


def check_text(text, allowed, required=()):
    """[{value, source}] for every number, or Refused naming the number that is not verified."""
    found = numbers_in(text)
    unknown = [n for n in found if n not in allowed]
    if unknown:
        raise Refused(f"numbers not in the SCO facts: {unknown}")
    missing = [n for n in required if n not in found]
    if missing:
        raise Refused(f"required numbers missing: {missing}")
    return [{"value": n, **allowed[n]} for n in found]


# ---------------------------------------------------------------- texts

RULE = {
    "en": {"decide": "Pack {plan} orders by {end} if the {wait} earlier dates can move; due by {wend} that is {pw} against {fw}. If any date is firm, keep FEFO and its {fefo}.",
           "call": "Hi, this is Sam from CrunchCo. Your {units} candy canes decide our shortage. Can you read me the expiry date on the label before the truck leaves?",
           "notice": "Hello, this is Sam at CrunchCo. Stock is short this week, so your order may ship a few days later than planned. I will confirm the new date today."},
    "pt-BR": {"decide": "Separe {plan} pedidos até {end} se as {wait} datas anteriores puderem mudar; com prazo até {wend} são {pw} contra {fw}. Se alguma data for firme, mantenha o FEFO e os seus {fefo}.",
              "call": "Olá, aqui é o Sam da CrunchCo. As suas {units} bengalas de doce decidem a nossa falta de estoque. Pode me dizer a validade da etiqueta antes de o caminhão sair?",
              "notice": "Olá, aqui é o Sam da CrunchCo. O estoque está curto nesta semana, então o seu pedido pode sair alguns dias depois do previsto. Confirmo a nova data hoje."},
    "es": {"decide": "Prepare {plan} pedidos hasta el {end} si las {wait} fechas anteriores pueden moverse; con plazo hasta el {wend} son {pw} contra {fw}. Si alguna fecha es firme, mantenga FEFO y sus {fefo}.",
           "call": "Hola, soy Sam de CrunchCo. Sus {units} bastones de caramelo deciden nuestra falta de stock. ¿Me puede leer la fecha de vencimiento de la etiqueta antes de que salga el camión?",
           "notice": "Hola, soy Sam de CrunchCo. El stock está corto esta semana, así que su pedido puede salir unos días más tarde de lo previsto. Hoy le confirmo la nueva fecha."},
    "zh-Hans": {"decide": "如果这 {wait} 个更早的日期可以调整，截至 {end} 打包 {plan} 单；截至 {wend} 到期的是 {pw} 对 {fw}。只要有一个日期不能改，就保持 FEFO 的 {fefo} 单。",
                "call": "您好，我是 CrunchCo 的 Sam。您这 {units} 支拐杖糖决定了我们这次的缺货。卡车出发前，能告诉我标签上的到期日期吗？",
                "notice": "您好，我是 CrunchCo 的 Sam。本周库存不足，您的订单可能比计划晚几天发出。我今天会确认新的日期。"},
}


MONTHS = {"pt-BR": "jan fev mar abr mai jun jul ago set out nov dez", "es": "ene feb mar abr may jun jul ago sep oct nov dic"}


def local_day(day, locale):
    if locale == "en":
        return f"{day.strftime('%b')} {day.day}"
    if locale == "zh-Hans":
        return f"{day.month}月{day.day}日"
    return f"{day.day} {MONTHS[locale].split()[day.month - 1]}"


def rule_texts(d, locale):
    plan, fefo = d["decide"]["options"]
    week, end = d["decide"]["week"], date.fromisoformat(d["decide"]["horizon"]["end"])
    wend = date.fromisoformat(week["end"])
    vars_ = {"plan": plan["orders"], "fefo": fefo["orders"], "gain": plan["gain"], "wait": len(d["decide"]["waiting"]),
             "pw": week["plan"], "fw": week["fefo"], "end": local_day(end, locale), "wend": local_day(wend, locale),
             "units": d["call"]["truck"]["units"]}
    return {k: v.format(**vars_) for k, v in RULE[locale].items()}


def ask_model(d, locale, feedback=None):
    key = os.environ.get(TEXT_KEY, "").strip()
    if not key:
        raise Refused(f"{TEXT_KEY} is not set")
    # Only the fields the three messages need (Sol, gravador-isolado.patch 17/12): the truck ETA and the snapshot
    # start are not decision deadlines, and giving them made the model write day 11.
    dec, call = d["decide"], d["call"]
    units = call["truck"]["units"]
    plan, fefo = dec["options"]
    week = dec["week"]
    facts = {"call": {"supplier": call["supplier"], "units": units},
             "decide": {"horizon": {"end": dec["horizon"]["end"]}, "week": week, "rushproof": plan["orders"],
                        "fefo": fefo["orders"], "earlier_orders_waiting": len(dec["waiting"])}}
    instructions = (
        f"Write in {LOCALE_NAMES[locale]} for Sam at CrunchCo. Return JSON strings decide, call, notice. "
        "Use plain short sentences. No em dash. Use ASCII digits for every quantity and day. "
        "For dates use a month name and day, no years. These are plans, no shipping has occurred. "
        f"decide: at most 2 short sentences. By horizon.end RushProof covers {plan['orders']} orders "
        f"versus {fefo['orders']} with FEFO, only if the {len(dec['waiting'])} earlier promises can move. "
        f"For the week ending week.end, RushProof covers {week['plan']} versus {week['fefo']} with FEFO. "
        "Include both end dates and both comparisons, in this order. Keep FEFO if dates are firm. "
        f"call: Sam asks the supplier to read the expiry on the label of the {units} candy canes. "
        f"Include the digits {units} in call. No other numbers in call. At most 35 words. "
        "notice: tell the affected store about a possible delay due to short stock, "
        "no numbers, dates, promises or invented details. At most 35 words.")
    if feedback:
        instructions += f" Your previous answer was refused: {feedback}. Fix that."
    body = {"model": TEXT_MODEL, "store": False, "max_output_tokens": 600, "instructions": instructions,
            "input": json.dumps(facts, ensure_ascii=False),
            "text": {"format": {"type": "json_schema", "name": "sam_texts", "strict": True, "schema": {
                "type": "object", "additionalProperties": False, "required": ["decide", "call", "notice"],
                "properties": {k: {"type": "string"} for k in ("decide", "call", "notice")}}}}}
    request = Request("https://api.openai.com/v1/responses", data=json.dumps(body).encode(),
                      headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"})
    with urlopen(request, timeout=30) as response:
        raw = json.loads(response.read(200_000))
    if raw.get("status") != "completed":
        raise Refused(f"model answer incomplete: {raw.get('status')}")
    text = "".join(part.get("text", "") for item in raw.get("output", []) for part in item.get("content", [])
                   if part.get("type") == "output_text")
    return json.loads(text)


def checked_texts(d, locale, allowed, use_model):
    plan, fefo = d["decide"]["options"]
    week = d["decide"]["week"]
    required = {"decide": (plan["orders"], fefo["orders"], week["plan"], week["fefo"]), "call": (d["call"]["truck"]["units"],),
                "notice": ()}
    rule = rule_texts(d, locale)
    result, feedback, attempts = {}, None, []
    model = None
    if use_model:
        for _ in range(2):
            try:
                model = ask_model(d, locale, feedback)
                for k in required:
                    check_text(model[k], allowed, required[k])
                    if "\u2014" in model[k]:
                        raise Refused("em dash in the text")
                if numbers_in(model["notice"]):
                    raise Refused("no numbers or dates in the store notice")
                break
            except Refused as error:
                attempts.append(str(error))
                feedback, model = str(error), None
    for k in required:
        text, source = (model[k], "model") if model else (rule[k], "rule")
        result[k] = {"text": text, "source": source, "checks": check_text(text, allowed, required[k])}
    return result, attempts


# ---------------------------------------------------------------- narration

NARRATION = {
    "en": "Sam's Monday. First, call {supplier}: their {units} candy canes decide the shortage, so ask for the label date. "
          "Second, switch the gingerbread lot on {switch}: the old one has exactly {old} days left and never ships. "
          "Third, outdoor humidity stayed at {hum} percent or more for an hour: read the indoor sensor. "
          "And the decision: {decide}",
    "pt-BR": "A segunda do Sam. Primeiro, ligue para a {supplier}: as {units} bengalas de doce decidem a falta, então peça a validade da etiqueta. "
             "Segundo, troque o lote de gengibre em {switch}: o antigo tem exatamente {old} dias e nunca sai. "
             "Terceiro, a umidade lá fora ficou em {hum} por cento ou mais por uma hora: leia o sensor interno. "
             "E a decisão: {decide}",
    "es": "El lunes de Sam. Primero, llame a {supplier}: sus {units} bastones de caramelo deciden la falta, así que pida la fecha de la etiqueta. "
          "Segundo, cambie el lote de jengibre el {switch}: el antiguo tiene exactamente {old} días y nunca sale. "
          "Tercero, la humedad exterior se mantuvo en {hum} por ciento o más durante una hora: lea el sensor interior. "
          "Y la decisión: {decide}",
    "zh-Hans": "Sam 的周一。第一，致电 {supplier}：他们的 {units} 支拐杖糖决定这次缺货，请询问标签上的日期。"
               "第二，{switch} 更换姜饼批次：旧批次正好剩 {old} 天，一律不发。"
               "第三，室外湿度在 {hum}% 或以上持续了一小时：请读取室内传感器。"
               "最后是决策：{decide}",
}


def narration_text(d, locale, decide_text):
    switch = date.fromisoformat(d["pack"]["day"])
    names = {"en": switch.strftime("%B %-d"), "pt-BR": f"{switch.day} de dezembro", "es": f"{switch.day} de diciembre",
             "zh-Hans": f"12 月 {switch.day} 日"}
    text = NARRATION[locale].format(supplier=d["call"]["supplier"], units=d["call"]["truck"]["units"],
                                    switch=names[locale], old=d["pack"]["from"]["days_left"],
                                    hum=d["check"]["threshold_pct"], decide=decide_text)
    return spoken(text, locale)


def spoken(text, locale):
    """How the voice must say it. In English Cedar reads FEFO as "FIFO" (Sol, ouvido-2330), the opposite rule, so the
    narration spells it and names it once. Only the spoken script changes; the texts on screen keep FEFO."""
    if locale == "en" and "FEFO" in text:
        text = text.replace("FEFO", "F-E-F-O, first expired first out,", 1).replace("FEFO", "F-E-F-O")
        text = text.replace("first out,,", "first out,").replace("first out,.", "first out.")
    return text


def record_audio(locale, text):
    sys.path.insert(0, str(ROOT))
    from scripts.gpt_summary_audio import synthesize_gpt_summary
    wave_bytes = synthesize_gpt_summary(locale, text, VOICE, max_tokens=2048)  # 1024 cut 40 s clips (Sol 17/12)
    AUDIO.mkdir(parents=True, exist_ok=True)
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        target = AUDIO / f"sam-monday-{locale}.m4a"
        with tempfile.NamedTemporaryFile(suffix=".wav") as source:
            source.write(wave_bytes)
            source.flush()
            subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-i", source.name, "-c:a", "aac", "-b:a", "64k",
                            str(target)], check=True, timeout=60)
    else:
        target = AUDIO / f"sam-monday-{locale}.wav"
        target.write_bytes(wave_bytes)
    data = target.read_bytes()
    return {"src": f"./audio/{target.name}", "bytes": len(data), "sha256": sha256(data).hexdigest(), "voice": VOICE}


REQUIRED = lambda d: {"decide": (d["decide"]["options"][0]["orders"], d["decide"]["options"][1]["orders"],
                                  d["decide"]["week"]["plan"], d["decide"]["week"]["fefo"]),
                      "call": (d["call"]["truck"]["units"],), "notice": ()}


def write_outputs(out):
    text = json.dumps(out, ensure_ascii=False, indent=2) + "\n"
    OUT.write_text(text, encoding="utf-8")
    (OPERATOR / "sam-ai.json").write_text(text, encoding="utf-8")
    (OPERATOR / "audio").mkdir(exist_ok=True)
    for entry in out["locales"].values():
        name = entry["narration"].get("src", "").rsplit("/", 1)[-1]
        if name:
            shutil.copyfile(AUDIO / name, OPERATOR / "audio" / name)


def rebind(d, allowed, recorded_path, audio_dir):
    """Offline: bind a recorded manifest to the current facts. Texts must come from the model and pass the number
    check against the current facts (keys and sources recomputed). Audio is kept only when its narration text is
    still exactly the one the current templates produce and its bytes match the recording; otherwise the narration
    is marked pending and the Listen button stays hidden. Nothing is regenerated, nothing is edited by hand."""
    raw = Path(recorded_path).read_bytes()
    rec = json.loads(raw)
    if rec.get("format") != "rushproof_sam_ai_v1" or rec.get("text_model") != TEXT_MODEL or rec.get("voice") != VOICE:
        raise Refused("the recorded manifest is not a model recording of this format")
    need = REQUIRED(d)
    out = {"format": "rushproof_sam_ai_v1", "generated_utc": rec["generated_utc"], "text_model": TEXT_MODEL,
           "voice": VOICE, "facts_sha256": sha256(DATA.read_bytes()).hexdigest(),
           "recorded": {"manifest_sha256": sha256(raw).hexdigest(), "facts_sha256": rec["facts_sha256"],
                        "generated_utc": rec["generated_utc"]},
           "rebound_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"), "locales": {}}
    pending = []
    for locale in LOCALES:
        old = rec["locales"][locale]
        entry = {}
        for k in ("decide", "call", "notice"):
            if old[k].get("source") != "model":
                raise Refused(f"{locale} {k} was not written by the model")
            if k == "notice" and numbers_in(old[k]["text"]):
                raise Refused(f"{locale} notice has numbers")
            entry[k] = {"text": old[k]["text"], "source": "model",
                        "checks": check_text(old[k]["text"], allowed, need[k])}
        entry["model_refusals"] = old.get("model_refusals", [])
        text = narration_text(d, locale, entry["decide"]["text"])
        check_text(text, allowed)
        entry["narration"] = {"text": text}
        said = old.get("narration", {})
        clip = Path(audio_dir) / Path(said.get("src", "")).name if said.get("src") else None
        if said.get("text") == text and clip and clip.is_file() and sha256(clip.read_bytes()).hexdigest() == said.get("sha256"):
            AUDIO.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(clip, AUDIO / clip.name)
            entry["narration"].update({k: said[k] for k in ("src", "bytes", "sha256", "voice")})
        else:
            entry["narration"]["pending"] = "narration text differs from the recording; run --narration-only"
            pending.append(locale)
        out["locales"][locale] = entry
        print(f"{locale}: texts rebound, numbers {sum(len(entry[k]['checks']) for k in need)}, "
              f"audio={'kept' if 'src' in entry['narration'] else 'pending'}", file=sys.stderr)
    write_outputs(out)
    return pending


def narration_only(d, allowed):
    """Record Cedar only for narrations without audio (after --rebind), from the current manifest's texts."""
    cur = json.loads(OUT.read_text(encoding="utf-8"))
    if cur.get("facts_sha256") != sha256(DATA.read_bytes()).hexdigest():
        raise Refused("the manifest is bound to other facts; run --rebind first")
    problems = []
    for locale in LOCALES:
        entry = cur["locales"][locale]
        text = narration_text(d, locale, entry["decide"]["text"])
        if entry["narration"].get("src") and entry["narration"]["text"] == text:
            continue
        check_text(text, allowed)
        try:
            entry["narration"] = {"text": text, **record_audio(locale, text)}
            cur["narrated_utc"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
            problems.append(f"{locale} audio: {error}")
        print(f"{locale}: audio={'src' in entry['narration']}", file=sys.stderr)
    write_outputs(cur)
    return problems


HEAR_MODEL = "gpt-4o-transcribe"
HEAR_LANG = {"en": "en", "pt-BR": "pt", "es": "es", "zh-Hans": "zh"}


def transcribe(path, locale):
    """Speech to text for one clip (OpenAI transcription). Numbers are asked for as digits."""
    key = (os.environ.get("SCO_SUMMARY_OPENAI_API_KEY") or os.environ.get(TEXT_KEY) or "").strip()
    if not key:
        raise Refused("SCO_SUMMARY_OPENAI_API_KEY is not set")
    boundary = "rp" + sha256(os.urandom(16)).hexdigest()[:24]
    fields = {"model": HEAR_MODEL, "language": HEAR_LANG[locale], "response_format": "json",
              "prompt": "Sam's Monday, a warehouse briefing for Sam at CrunchCo. Write every number, day and percentage "
                        "with digits."}
    body = b"".join(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode() for k, v in fields.items())
    body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{Path(path).name}\"\r\n"
             "Content-Type: audio/mp4\r\n\r\n").encode() + Path(path).read_bytes() + f"\r\n--{boundary}--\r\n".encode()
    request = Request("https://api.openai.com/v1/audio/transcriptions", data=body,
                      headers={"Authorization": f"Bearer {key}", "Content-Type": f"multipart/form-data; boundary={boundary}"})
    try:
        with urlopen(request, timeout=90) as response:
            return json.loads(response.read(200_000))["text"]
    except HTTPError as error:
        raise Refused(f"transcription HTTP {error.code}: {error.read(400).decode('utf-8', 'replace')}") from None


# Spoken numbers come back as digits or as words ("three", "três", "setenta y uno", "七十一"). Both sides, the
# written narration and what was heard, go through the same normalisation, so an article that is also a number
# ("uma hora", "一小时") counts on both sides and a missing "three" or a 121 heard for 71 still breaks the match.
_UNITS = {
    "en": {"zero": 0, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9,
           "ten": 10, "eleven": 11, "twelve": 12, "thirteen": 13, "fourteen": 14, "fifteen": 15, "sixteen": 16,
           "seventeen": 17, "eighteen": 18, "nineteen": 19, "twenty": 20, "thirty": 30, "forty": 40, "fifty": 50,
           "sixty": 60, "seventy": 70, "eighty": 80, "ninety": 90,
           "fourteenth": 14, "twentieth": 20, "twenty-fifth": 25},
    "pt-BR": {"zero": 0, "um": 1, "uma": 1, "dois": 2, "duas": 2, "três": 3, "tres": 3, "quatro": 4, "cinco": 5,
              "seis": 6, "sete": 7, "oito": 8, "nove": 9, "dez": 10, "onze": 11, "doze": 12, "treze": 13,
              "catorze": 14, "quatorze": 14, "quinze": 15, "dezesseis": 16, "dezessete": 17, "dezoito": 18,
              "dezenove": 19, "vinte": 20, "trinta": 30, "quarenta": 40, "cinquenta": 50, "sessenta": 60,
              "setenta": 70, "oitenta": 80, "noventa": 90, "cem": 100, "cento": 100},
    "es": {"cero": 0, "un": 1, "uno": 1, "una": 1, "dos": 2, "tres": 3, "cuatro": 4, "cinco": 5, "seis": 6, "siete": 7,
           "ocho": 8, "nueve": 9, "diez": 10, "once": 11, "doce": 12, "trece": 13, "catorce": 14, "quince": 15,
           "dieciséis": 16, "diecisiete": 17, "dieciocho": 18, "diecinueve": 19, "veinte": 20, "veintiuno": 21,
           "veintiún": 21, "veintiuna": 21, "veintidós": 22, "veintitrés": 23, "veinticuatro": 24, "veinticinco": 25,
           "veintiséis": 26, "veintisiete": 27, "veintiocho": 28, "veintinueve": 29, "treinta": 30, "cuarenta": 40,
           "cincuenta": 50, "sesenta": 60, "setenta": 70, "ochenta": 80, "noventa": 90, "cien": 100, "ciento": 100},
}
_JOIN = {"en": {"and"}, "pt-BR": {"e"}, "es": {"y"}}
_ZH = {"零": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}


def _zh_value(run):
    total, current = 0, 0
    for ch in run:
        if ch in _ZH:
            current = _ZH[ch]
        elif ch == "十":
            total += (current or 1) * 10
            current = 0
        elif ch == "百":
            total += (current or 1) * 100
            current = 0
    return total + current


# Words that are not quantities: list order ("First", 第一), weekday (周一), "per cent" (cento/ciento = 100).
_NOT_QUANTITY = {"en": r"\b(first|second|third)\b", "pt-BR": r"\b(primeiro|segundo|terceiro|por cento)\b",
                 "es": r"\b(primero|segundo|tercero|por ciento)\b", "zh-Hans": r"第[一二三四五六七八九十]|周[一二三四五六日]|星期[一二三四五六日天]"}


def spoken_numbers(text, locale):
    """Numbers in reading order, from digits and from number words of the locale."""
    text = re.sub(_NOT_QUANTITY[locale], " ", text, flags=re.I)
    if locale == "pt-BR":  # "20 dez" is December, not ten
        text = re.sub(r"\b(\d{1,2})\s+(de\s+)?dez\b\.?", r"\1 dezembro", text, flags=re.I)
    if locale == "zh-Hans":
        out = []
        for m in re.finditer(r"\d[\d,.]*|[零一二两三四五六七八九十百]+", text):
            out.extend(numbers_in(m.group())) if m.group()[0].isdigit() else out.append(_zh_value(m.group()))
        return out
    units, joins = _UNITS[locale], _JOIN[locale]
    out, current = [], None

    def fits(cur, v):  # "seventy" + "one", "ciento" + "veintiún", "cento e trinta" + "e um"; never "126" + "3"
        return cur is not None and ((v < 10 and cur % 10 == 0) or (10 <= v < 100 and cur % 100 == 0))
    for tok in re.findall(r"\d[\d,.]*\d|\d|[^\W\d_]+(?:-[^\W\d_]+)*|[^\w\s]", text.lower()):
        words = tok.split("-")
        if all(w in units or w == "hundred" for w in words) and tok[0].isalpha():
            for w in words:
                if w == "hundred":
                    current = (current or 1) * 100
                elif fits(current, units[w]):
                    current += units[w]
                else:
                    if current is not None:
                        out.append(current)
                    current = units[w]
            continue
        if tok in joins and current is not None:
            continue
        if current is not None:
            out.append(current)
            current = None
        if tok[0].isdigit():
            out.extend(numbers_in(tok))
    if current is not None:
        out.append(current)
    return out


_NAME = {"zh-Hans": [(r"(山姆|萨姆|桑姆|三姆)", "Sam"), (r"^\s*(3|三)\s*的周一", "Sam 的周一")]}


def heard_check(text, heard, locale="en"):
    """The numbers said must be the numbers written, same values in the same order (Sol 17/12: a clip said 121 for 71;
    the first verifier lost a spoken "three"). The transcript is kept with the verdict."""
    for pattern, repl in _NAME.get(locale, []):
        heard = re.sub(pattern, repl, heard)
    said, written = spoken_numbers(heard, locale), spoken_numbers(text, locale)
    return {"model": HEAR_MODEL, "transcript": heard, "heard_numbers": said, "written_numbers": written,
            "match": said == written}


def verify_audio(hear=transcribe):
    """Listen back to every narration clip (also one withheld by an earlier check) and compare its numbers with the
    text. A mismatch moves the clip under "withheld", so the Listen button never plays it and a later check can
    restore it without anyone editing the manifest. Every locale must be checked: a pending narration is a problem."""
    cur = json.loads(OUT.read_text(encoding="utf-8"))
    problems, checked = [], 0
    for locale in LOCALES:
        n = cur["locales"][locale]["narration"]
        clipinfo = {k: n[k] for k in ("src", "bytes", "sha256", "voice") if k in n} if n.get("src") else n.get("withheld")
        if not clipinfo:
            problems.append(f"{locale}: no clip to check ({n.get('pending', 'no audio')})")
            continue
        clip = AUDIO / Path(clipinfo["src"]).name
        if not (clip.is_file() and sha256(clip.read_bytes()).hexdigest() == clipinfo["sha256"]):
            problems.append(f"{locale}: clip missing or changed")
            continue
        verdict = heard_check(n["text"], hear(clip, locale), locale)
        verdict["checked_utc"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        checked += 1
        if verdict["match"]:
            cur["locales"][locale]["narration"] = {"text": n["text"], **clipinfo, "heard": verdict}
        else:
            cur["locales"][locale]["narration"] = {"text": n["text"], "pending": "spoken numbers differ from the text",
                                                   "withheld": clipinfo, "heard": verdict}
            problems.append(f"{locale}: heard {verdict['heard_numbers']} for {verdict['written_numbers']}")
        print(f"{locale}: heard back {'ok' if verdict['match'] else 'MISMATCH'} {verdict['heard_numbers']}", file=sys.stderr)
    print(f"checked {checked} of {len(LOCALES)} clips", file=sys.stderr)
    write_outputs(cur)
    return problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--dry-run", action="store_true", help="no network: rule texts and narration scripts only")
    parser.add_argument("--rebind", metavar="MANIFEST", help="offline: bind a recorded manifest to the current facts")
    parser.add_argument("--audio", metavar="DIR", help="with --rebind: folder holding the recorded clips")
    parser.add_argument("--narration-only", action="store_true", help="record Cedar only where the narration is pending")
    parser.add_argument("--verify-audio", action="store_true", help="transcribe every clip and compare its numbers")
    args = parser.parse_args(argv)
    d = json.loads(DATA.read_text(encoding="utf-8"))
    allowed = verified_numbers(d)
    if args.rebind:
        try:
            pending = rebind(d, allowed, args.rebind, args.audio or Path(args.rebind).parent.parent / "audio")
        except (Refused, KeyError, OSError, ValueError) as error:
            print(f"PROBLEM: rebind refused: {error}", file=sys.stderr)
            return 1
        if pending:
            print(f"PENDING narration: {', '.join(pending)} (python3 -m scripts.record_sam_ai --narration-only)", file=sys.stderr)
        return 0
    if args.verify_audio:
        try:
            problems = verify_audio()
        except (Refused, KeyError, OSError, ValueError) as error:
            print(f"PROBLEM: {error}", file=sys.stderr)
            return 1
        for p in problems:
            print("PROBLEM:", p, file=sys.stderr)
        return 1 if problems else 0
    if args.narration_only:
        try:
            problems = narration_only(d, allowed)
            if not problems:
                problems = verify_audio()  # every new clip is heard back before it can play
        except (Refused, KeyError, OSError, ValueError) as error:
            print(f"PROBLEM: {error}", file=sys.stderr)
            return 1
        for p in problems:
            print("PROBLEM:", p, file=sys.stderr)
        return 1 if problems else 0
    out = {"format": "rushproof_sam_ai_v1", "generated_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
           "text_model": None if args.dry_run else TEXT_MODEL, "voice": None if args.dry_run else VOICE,
           "facts_sha256": sha256(DATA.read_bytes()).hexdigest(), "locales": {}}
    problems = []
    for locale in LOCALES:
        texts, attempts = checked_texts(d, locale, allowed, use_model=not args.dry_run)
        entry = {**texts, "model_refusals": attempts,
                 "narration": {"text": narration_text(d, locale, texts["decide"]["text"])}}
        check_text(entry["narration"]["text"], allowed)
        if not args.dry_run:
            try:
                entry["narration"].update(record_audio(locale, entry["narration"]["text"]))
            except (RuntimeError, ValueError, OSError, subprocess.SubprocessError) as error:
                problems.append(f"{locale} audio: {error}")
        out["locales"][locale] = entry
        print(f"{locale}: decide={texts['decide']['source']} call={texts['call']['source']} "
              f"notice={texts['notice']['source']} audio={'src' in entry['narration']}"
              + (f" refusals={attempts}" if attempts else ""), file=sys.stderr)
    write_outputs(out)
    for p in problems:
        print("PROBLEM:", p, file=sys.stderr)
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
