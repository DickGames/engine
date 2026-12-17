"""Smoke-test a copied mauri executable without developer tools on PATH."""
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path


def check(source, tmp):
    binary = tmp / source.name
    shutil.copy2(source, binary)
    env = {key: os.environ[key] for key in ('SystemRoot', 'WINDIR', 'TMPDIR', 'TMP', 'TEMP') if key in os.environ}
    env.update(PATH='', HOME=str(tmp), USERPROFILE=str(tmp))
    options = dict(env=env, cwd=tmp, text=True, encoding='utf8')
    project = tmp / 'game with spaces'

    def cli(*args):
        return json.loads(subprocess.check_output([binary, *args], timeout=30, **options))

    cli('new', project, '--lang', 'ts')
    cli('validate', project)
    cli('build', project)
    catalog = cli('tools')
    with subprocess.Popen([binary, 'mcp', project], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, **options) as proc:
        seq = 0

        def request(method, params):
            nonlocal seq
            seq += 1
            msg = dict(jsonrpc='2.0', method=method, params=params)
            if not method.startswith('notifications/'):
                msg['id'] = seq
            print(json.dumps(msg), file=proc.stdin, flush=True)
            if 'id' in msg:
                response = json.loads(proc.stdout.readline())
                assert response['id'] == seq, response
                return response['result']

        def tool(args, error=False):
            res = request('tools/call', dict(name='project_2d', arguments=args))
            assert bool(res.get('isError')) == error, res
            return None if error else json.loads(res['content'][0]['text'])

        request('initialize', dict(protocolVersion='2025-11-25', capabilities={},
                                   clientInfo=dict(name='standalone', version='1')))
        request('notifications/initialized', {})
        assert request('tools/list', {})['tools'] == catalog
        rev = tool(dict(op='inspect'))['revision']
        edit = dict(op='apply', expectedRevision=rev, changes=[dict(node='beacon', set=dict(x=82))])
        applied = tool(edit)
        assert applied['revision'] != rev
        tool(edit, error=True)
        assert tool(applied['undo'])['revision'] == rev
        tool(dict(op='build'))
        proc.stdin.close()
        assert proc.wait(timeout=10) == 0

    with subprocess.Popen([binary, 'serve', project], stdout=subprocess.PIPE, **options) as proc:
        try:
            url = proc.stdout.readline().strip()
            assert url.startswith('http://127.0.0.1:'), url
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
            with opener.open(url, timeout=5) as response:
                assert response.read() == (project / 'dist/index.html').read_bytes()
        finally:
            proc.terminate()
            proc.wait(timeout=10)
    return dict(platform=platform.platform(), binary=source.name, bytes=binary.stat().st_size,
                sha256=hashlib.sha256(binary.read_bytes()).hexdigest(), tools=len(catalog),
                emptyPath=True, ts=True, cli=True, mcp=True, served=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory:
        print(json.dumps(check(Path(sys.argv[1]).resolve(strict=True), Path(directory))))
