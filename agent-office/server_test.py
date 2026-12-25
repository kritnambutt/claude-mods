"""python3 agent-office/server_test.py"""
import http.client
import os
import tempfile
import threading

from server import office

with tempfile.TemporaryDirectory() as folder:
    os.mkdir(f'{folder}/data')
    for name in ('index.html', 'data/s.js'):
        with open(f'{folder}/{name}', 'w') as f:
            f.write('hello')
    server = office(folder, 0)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()

    def get(path, site=None, host=f'localhost:{port}'):
        c = http.client.HTTPConnection('127.0.0.1', port)
        c.request('GET', path, headers={'Host': host, **({'Sec-Fetch-Site': site} if site else {})})
        return c.getresponse().status

    assert get('/', 'none') == get('/', 'cross-site') == get('/data/s.js?1', 'same-origin') == get('/who') == 200
    # another web site, another port of this computer, no word of who asks, and a name pointed at this computer
    assert get('/data/s.js', 'cross-site') == get('/data/s.js', 'same-site') == get('/data/s.js') == 403
    assert get('/', 'none', 'evil.example') == get('/data/s.js', 'same-origin', f'evil.example:{port}') == 403
    assert get('/data/', 'same-origin') == get('/../server.py', 'same-origin') == 404
    server.shutdown()
print('ok')
