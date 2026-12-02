#!/usr/bin/env python3
"""Build the authenticated Course Studio shell for GitHub Pages."""

from __future__ import annotations

import base64
import binascii
import json
import os
import re
import shutil
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "course_lib" / "static"
OUTPUT = ROOT / "dist_pages"
PAGES_BASE = "/course-studio/"
ASSETS = ("theme-init.js", "style.css", "app.js", "delight.js", "squircle.js", "illustrations.js", "favicon.svg", "sw.js",
          "vendor/codemirror.bundle.mjs", "vendor/codemirror.LICENSE", "vendor/posthog-js.bundle.mjs", "vendor/posthog-js.LICENSE",
          "vendor/katex/katex.min.css", "vendor/katex/katex.min.js", "vendor/katex/auto-render.min.js", "vendor/katex/LICENSE",
          "vendor/supabase-js/supabase.js", "vendor/supabase-js/LICENSE",
          "python-runner.html", "python-runner.js", "privacy.html", "privacy-content.html", "privacy.js")
# Consent-first analytics: the PostHog ingestion and assets hosts, EU cloud only.
POSTHOG_HOSTS = ("https://eu.i.posthog.com", "https://eu-assets.i.posthog.com")


def public_config() -> dict[str, str | bool]:
    values = {}
    dotenv = ROOT / ".env"
    if dotenv.is_file():
        for line in dotenv.read_text(encoding="utf-8").splitlines():
            key, sep, value = line.strip().removeprefix("export ").partition("=")
            key = key.strip()
            if sep and key in {"SUPABASE_URL", "SUPABASE_ANON_KEY", "POSTHOG_KEY"}:
                values[key] = value.strip().strip('"\'')
    url = os.environ.get("SUPABASE_URL", values.get("SUPABASE_URL", ""))
    key = os.environ.get("SUPABASE_ANON_KEY", values.get("SUPABASE_ANON_KEY", ""))
    posthog_key = os.environ.get("POSTHOG_KEY", values.get("POSTHOG_KEY", ""))

    parsed = urlsplit(url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.query or parsed.fragment:
        raise ValueError("Set SUPABASE_URL to the HTTPS URL of your Supabase project.")
    if not key.startswith("sb_publishable_"):
        try:
            payload = key.split(".")[1]
            role = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))["role"]
        except (IndexError, KeyError, ValueError, TypeError, binascii.Error):
            role = None
        if role != "anon":
            raise ValueError("Set SUPABASE_ANON_KEY to a public anon or publishable key.")
    if posthog_key and not re.fullmatch(r"phc_[A-Za-z0-9]{16,}", posthog_key):
        raise ValueError("Set POSTHOG_KEY to a PostHog web project key (phc_...) or leave it empty to disable analytics.")

    return {
        "staticMode": True,
        "assetBase": ".",
        "localRunnerUrl": "http://127.0.0.1:8787",
        "supabaseUrl": url,
        "supabaseAnonKey": key,
        # Empty key = analytics fully disabled: no banner, no PostHog code, nothing to consent to.
        "posthogKey": posthog_key,
    }


def check_public_shell_policy(html: str) -> None:
    """The Pages shell stays a strict public boundary: self-hosted scripts and fonts, EU PostHog only."""
    policy = re.search(r'http-equiv="Content-Security-Policy"\s+content="([^"]+)"', html)
    if not policy:
        raise ValueError("index.html must declare its Content-Security-Policy.")
    directives = dict(directive.strip().split(" ", 1) for directive in policy[1].split(";"))
    script_src = directives.get("script-src", "")
    if "'unsafe-inline'" in script_src:
        raise ValueError("script-src must not allow 'unsafe-inline'.")
    if script_src != "'self'":
        raise ValueError("script-src must be 'self': every script is vendored under static/vendor.")
    if directives.get("form-action") != "'self'":
        raise ValueError("form-action must be 'self': the shell never posts anywhere else.")
    connect_src = directives.get("connect-src", "")
    for host in POSTHOG_HOSTS:
        if host not in connect_src:
            raise ValueError(f"connect-src must allow {host} for EU-hosted PostHog.")
    if "https://cdn.jsdelivr.net" in html:
        raise ValueError("No CDN before consent: KaTeX and supabase-js must be vendored under static/vendor.")
    if "fonts.googleapis.com" in html or "fonts.gstatic.com" in html:
        raise ValueError("Fonts must be self-hosted: remove fonts.googleapis.com and fonts.gstatic.com.")


def build() -> None:
    public = public_config()
    config = json.dumps(public, indent=2).replace("<", "\\u003c")
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    check_public_shell_policy(html)
    marker = "<!-- APP_CONFIG -->"
    if html.count(marker) != 1:
        raise ValueError("index.html must contain one APP_CONFIG marker.")
    html = html.replace("/static/", "./").replace(marker, '<script src="./app-config.js"></script>')
    privacy = (STATIC / "privacy.html").read_text(encoding="utf-8")
    privacy = privacy.replace("/static/", "./")
    not_found = (STATIC / "404.html").read_text(encoding="utf-8")
    # GitHub serves this document at the missing URL, which may be several levels deep.
    not_found = not_found.replace("/static/", PAGES_BASE).replace('href="/"', f'href="{PAGES_BASE}"')
    config_js = f"window.APP_CONFIG = {config};\n"
    sounds = sorted((STATIC / "sfx").glob("*.wav"))
    if not sounds:
        raise ValueError("No sound assets found.")
    fonts = sorted((STATIC / "fonts").glob("*.woff2"))
    font_licenses = sorted((STATIC / "fonts").glob("*OFL.txt"))
    if len(fonts) != 7 or not font_licenses:
        raise ValueError("Expected the 7 self-hosted woff2 fonts and their OFL licenses.")
    # KaTeX ships its own glyph fonts next to the vendored stylesheet.
    katex_fonts = sorted((STATIC / "vendor" / "katex" / "fonts").glob("KaTeX_*"))
    if len(katex_fonts) != 60:
        raise ValueError("Expected the 60 vendored KaTeX glyph fonts.")

    with tempfile.TemporaryDirectory(prefix=".pages-build-", dir=ROOT) as tmp:
        stage = Path(tmp)
        site = stage / "site"
        site.mkdir()
        (site / "sfx").mkdir()
        (site / "fonts").mkdir()
        for name in ASSETS:
            destination = site / name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(STATIC / name, destination)
        for sound in sounds:
            shutil.copyfile(sound, site / "sfx" / sound.name)
        for font in fonts:
            shutil.copyfile(font, site / "fonts" / font.name)
        for license_file in font_licenses:
            shutil.copyfile(license_file, site / "fonts" / license_file.name)
        for glyph in katex_fonts:
            destination = site / "vendor" / "katex" / "fonts" / glyph.name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(glyph, destination)
        (site / "index.html").write_text(html, encoding="utf-8")
        (site / "privacy.html").write_text(privacy, encoding="utf-8")
        (site / "404.html").write_text(not_found, encoding="utf-8")
        (site / "app-config.js").write_text(config_js, encoding="utf-8")
        (site / ".nojekyll").touch()

        expected = {".nojekyll", "index.html", "privacy.html", "404.html", "app-config.js", *ASSETS,
                    *(f"sfx/{sound.name}" for sound in sounds), *(f"fonts/{font.name}" for font in fonts),
                    *(f"fonts/{license_file.name}" for license_file in font_licenses),
                    *(f"vendor/katex/fonts/{glyph.name}" for glyph in katex_fonts)}
        actual = {file.relative_to(site).as_posix() for file in site.rglob("*") if file.is_file()}
        if actual != expected:
            raise ValueError("Unexpected files in the Pages build.")
        previous = stage / "previous"
        if OUTPUT.exists():
            OUTPUT.rename(previous)
        try:
            site.rename(OUTPUT)
        except OSError:
            if previous.exists():
                previous.rename(OUTPUT)
            raise

    print(f"Built dist_pages/ with {len(ASSETS)} frontend assets, {len(sounds)} sounds and {len(fonts)} self-hosted fonts."
          + ("" if public["posthogKey"] else " Analytics stay disabled: no POSTHOG_KEY was set."))


if __name__ == "__main__":
    try:
        build()
    except (OSError, ValueError) as exc:
        raise SystemExit(f"Pages build failed. {exc}") from exc
