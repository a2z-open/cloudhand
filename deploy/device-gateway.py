"""Add the paired-device endpoint to the CloudHand Caddy site. Other sites pass through verbatim."""
import re
import sys
from textwrap import indent


def render(config):
    sites = list(re.finditer(r'^([^\s{}]+) \{\n(?:(?!^\}).)*^\}', config, re.M | re.S))
    matches = [s for s in sites if 'header_up Host 127.0.0.1:4327' in s.group()]
    if len(matches) != 1:
        raise ValueError('Expected exactly one CloudHand workspace site.')
    site = matches[0]
    original = site.group()
    if '@cloudhandDevice' in original:
        return config
    auth = re.search(r'^  basic_?auth \{\n(?:    [^\n]*\n)+  \}\n', original, re.M)
    proxy = re.search(r'^  reverse_proxy 127\.0\.0\.1:4327 \{\n(?:    [^\n]*\n)+  \}\n', original, re.M)
    origin = '  respond @wrongOrigin 403\n'
    if not (auth and proxy and origin in original):
        raise ValueError('Unrecognized workspace gateway. Existing configuration was preserved.')
    device = """  route {
    respond @wrongOrigin 403
    @cloudhandDevice {
      method POST
      path /device/v1
    }
    handle @cloudhandDevice {
      rewrite * /device/v1
      reverse_proxy 127.0.0.1:4327 {
        header_up Host 127.0.0.1:4327
        header_up -Authorization
        header_up -Cookie
      }
    }
    handle {
"""
    device += indent(auth.group(), '    ') + indent(proxy.group(), '    ') + '    }\n  }\n'
    updated = original.replace(auth.group(), '', 1).replace(origin, '', 1).replace(proxy.group(), device, 1)
    return config[:site.start()] + updated + config[site.end():]


if __name__ == '__main__':
    sys.stdout.write(render(sys.stdin.read()))
