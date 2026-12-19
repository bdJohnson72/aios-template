#!/usr/bin/env python3
"""Start the AIOS: python3 aios.py [--demo | --live] [--port N]

Reads aios.ini. In demo mode (no Orca on this machine, or --demo) every tab runs on the made-up data in demo/. Open the URL it prints.
"""
import os, sys, webbrowser

ROOT = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(ROOT, "server"))
sys.path.insert(0, ROOT)
args = sys.argv[1:]
if "--demo" in args:
    os.environ["AIOS_MODE"] = "demo"
if "--live" in args:
    os.environ["AIOS_MODE"] = "live"
if "--port" in args:
    os.environ["AIOS_PORT"] = args[args.index("--port") + 1]

import config  # noqa: E402

if config.mode() == "demo":
    from demo import fake  # noqa: E402
    fake.install()
import server  # noqa: E402

if __name__ == "__main__":
    if "--no-open" not in args:
        webbrowser.open("http://127.0.0.1:%d/aios/" % config.PORT)
    server.main()
