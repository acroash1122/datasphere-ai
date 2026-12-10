r"""Start one AI server, or report the existing DataSphere instance.

Reserve the port before importing the application or starting model preload.
Run from ai-pipeline/: .\venv\Scripts\python.exe start.py
"""
import argparse
import errno
import json
import os
import socket
from urllib.error import URLError
from urllib.request import ProxyHandler, build_opener

from dotenv import load_dotenv


def existing_pipeline(host, port):
    """Only identify a service that exposes this application's API and health."""
    target = '127.0.0.1' if host == '0.0.0.0' else host
    if ':' in target:
        target = f'[{"::1" if target == "::" else target}]'
    base = f'http://{target}:{port}'
    opener = build_opener(ProxyHandler({}))
    try:
        with opener.open(base + '/openapi.json', timeout=2) as response:
            api = json.load(response)
        if api.get('info', {}).get('title') != 'DataSphere AI Pipeline' or not {
            '/health', '/ready', '/pipeline/run', '/mongo/plan', '/recommendations',
        }.issubset(api.get('paths', {})):
            return None
        with opener.open(base + '/health', timeout=2) as response:
            health = json.load(response)
        return health if health.get('status') == 'ok' else None
    except (OSError, URLError, ValueError, AttributeError):
        return None


def main(argv=None):
    load_dotenv()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--host', default=os.getenv('HOST', '127.0.0.1'))
    parser.add_argument('--port', type=int, default=int(os.getenv('PORT', '8000')))
    args = parser.parse_args(argv)
    family = socket.AF_INET6 if ':' in args.host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as listener:
        # Windows SO_REUSEADDR can allow another process to steal a bound port.
        if os.name == 'nt':
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            listener.bind((args.host, args.port))
        except OSError as error:
            if error.errno not in (errno.EADDRINUSE, errno.EACCES) and getattr(error, 'winerror', None) not in (10048, 10013):
                print(f'[start] Cannot bind {args.host}:{args.port}: {error}')
                return 1
            health = existing_pipeline(args.host, args.port)
            if health is None:
                print(f'[start] Port {args.port} is occupied; could not verify a DataSphere AI service. '
                      'Check the existing listener before restarting. No process was stopped.')
                return 1
            if health.get('model_error'):
                print(f'[start] DataSphere AI is already running on port {args.port}, '
                      'but model loading failed. Check that server\'s logs.')
                return 1
            state = 'ready' if health.get('model_loaded') else 'loading' if health.get('model_loading') else 'waiting for first request'
            print(f'[start] DataSphere AI is already running on port {args.port}; model {state}. '
                  'Using the existing service. No second server was started.')
            return 0

        # A pre-bound socket prevents a competing startup between the check and
        # Uvicorn startup. The existing application/lifespan is used unchanged.
        import uvicorn

        server = uvicorn.Server(uvicorn.Config('main:app', host=args.host, port=args.port))
        server.run(sockets=[listener])
        return 0 if server.started else 1


if __name__ == '__main__':
    raise SystemExit(main())
