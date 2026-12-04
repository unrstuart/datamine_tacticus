#!/usr/bin/env python3
"""Serve the model viewer on this machine only.

usage (from the repo root):  unitypy/bin/python3 -I model_viewer/serve.py [port]
"""
import functools
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.glb': 'model/gltf-binary'}

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')  # pick up rebuilt models without a hard reload
        super().end_headers()

    def log_message(self, *args):
        pass


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
handler = functools.partial(Handler, directory=str(Path(__file__).resolve().parent))
print(f'model viewer: http://127.0.0.1:{port}/', flush=True)
ThreadingHTTPServer(('127.0.0.1', port), handler).serve_forever()
