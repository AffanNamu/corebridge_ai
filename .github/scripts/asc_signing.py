#!/usr/bin/env python3
"""Signing for the iOS release without a Mac: the App Store Connect API key makes what the build needs.

  asc_signing.py create   Makes a private key and an Apple Distribution certificate for it, then an App Store
                          provisioning profile for the bundle ID with that certificate. Writes
                          $RUNNER_TEMP/dist_cert.p12 and $RUNNER_TEMP/profile.mobileprovision, and appends
                          ASC_CERT_ID, ASC_PROFILE_ID, IOS_PROVISION_PROFILE_NAME and IOS_DIST_CERT_PASSWORD to
                          $GITHUB_ENV (the password is masked in the log).
  asc_signing.py cleanup  Deletes that profile and revokes that certificate (the run's own, never another).

Both live only for one run, so the account never fills up its few distribution certificates and no private key
is kept anywhere. Builds already uploaded are re-signed by Apple and are not affected by the revoke.

Environment: ASC_API_KEY_ID, ASC_API_ISSUER_ID, ASC_API_KEY_P8_B64, BUNDLE_ID, RUNNER_TEMP, GITHUB_ENV,
GITHUB_RUN_NUMBER. ASC_API_BASE overrides the API address (tests only). Standard library + the openssl binary.
"""

import base64
import json
import os
import secrets
import subprocess
import sys
import time
import urllib.error
import urllib.request

API = os.environ.get('ASC_API_BASE', 'https://api.appstoreconnect.apple.com').rstrip('/')
TMP = os.environ.get('RUNNER_TEMP', '/tmp')


def fail(message):
    print(f'::error::{message}')
    sys.exit(1)


def env(name):
    value = ''.join(os.environ.get(name, '').split())
    if not value:
        fail(f'{name} is not set.')
    return value


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode()


def der_to_raw(sig):
    """An ECDSA signature from openssl (DER SEQUENCE of two INTEGERs) as the 64 bytes r || s that ES256 wants."""
    def read_len(b, i):
        n = b[i]
        if n < 0x80:
            return n, i + 1
        k = n & 0x7F
        return int.from_bytes(b[i + 1:i + 1 + k], 'big'), i + 1 + k
    if sig[0] != 0x30:
        raise ValueError('not a DER sequence')
    _, i = read_len(sig, 1)
    out = b''
    for _ in range(2):
        if sig[i] != 0x02:
            raise ValueError('not a DER integer')
        n, i = read_len(sig, i + 1)
        out += sig[i:i + n].lstrip(b'\x00').rjust(32, b'\x00')
        i += n
    return out


def jwt(key_path):
    header = {'alg': 'ES256', 'kid': env('ASC_API_KEY_ID'), 'typ': 'JWT'}
    now = int(time.time())
    payload = {'iss': env('ASC_API_ISSUER_ID'), 'iat': now, 'exp': now + 1100, 'aud': 'appstoreconnect-v1'}
    signing_input = f'{b64url(json.dumps(header).encode())}.{b64url(json.dumps(payload).encode())}'
    der = subprocess.run(['openssl', 'dgst', '-sha256', '-sign', key_path], input=signing_input.encode(),
                         capture_output=True, check=True).stdout
    return f'{signing_input}.{b64url(der_to_raw(der))}'


def api_key_file():
    path = os.path.join(TMP, 'asc_api_key.p8')
    raw = base64.b64decode(env('ASC_API_KEY_P8_B64'))
    with open(path, 'wb') as f:
        f.write(raw)
    os.chmod(path, 0o600)
    if b'PRIVATE KEY' not in raw:
        fail('ASC_API_KEY_P8_B64 is not a base64 .p8 key (it should decode to -----BEGIN PRIVATE KEY-----).')
    return path


def call(token, method, path, body=None):
    req = urllib.request.Request(f'{API}{path}', method=method,
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            text = res.read().decode()
            return res.status, json.loads(text) if text else {}
    except urllib.error.HTTPError as err:
        text = err.read().decode(errors='replace')
        try:
            detail = '; '.join(e.get('detail') or e.get('title', '') for e in json.loads(text).get('errors', []))
        except ValueError:
            detail = text[:300]
        return err.code, {'error': detail or f'HTTP {err.code}'}


def explain(status, what, detail):
    if status == 401:
        fail(f'App Store Connect did not accept the API key ({what}): check ASC_API_KEY_ID, ASC_API_ISSUER_ID and '
             f'ASC_API_KEY_P8_B64. {detail}')
    if status == 403:
        fail(f'The API key may not {what}. In App Store Connect > Users and Access > Integrations, the key needs the '
             f'Admin role (or App Manager with access to Certificates, Identifiers & Profiles). {detail}')
    fail(f'Could not {what} (HTTP {status}): {detail}')


def openssl(*args):
    subprocess.run(['openssl', *args], check=True, capture_output=True)


def create():
    bundle_id = env('BUNDLE_ID')
    token = jwt(api_key_file())

    # 1. The App ID this profile is for.
    status, body = call(token, 'GET', f'/v1/bundleIds?filter[identifier]={bundle_id}&limit=20')
    if status != 200:
        explain(status, 'read the App IDs', body.get('error', ''))
    match = [d for d in body.get('data', []) if d.get('attributes', {}).get('identifier') == bundle_id]
    if not match:
        fail(f'No App ID {bundle_id} in this Apple developer account (Certificates, Identifiers & Profiles > Identifiers).')
    bundle_resource = match[0]['id']

    # 2. A new private key and an Apple Distribution certificate for it.
    key = os.path.join(TMP, 'dist_key.pem')
    csr = os.path.join(TMP, 'dist.csr')
    openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', csr,
            '-subj', '/CN=ARO AI CI/emailAddress=ci@invalid.example/C=US')
    os.chmod(key, 0o600)
    with open(csr) as f:
        csr_pem = f.read()
    status, body = call(token, 'POST', '/v1/certificates', {
        'data': {'type': 'certificates', 'attributes': {'certificateType': 'DISTRIBUTION', 'csrContent': csr_pem}}})
    if status == 409 or (status >= 400 and 'maximum' in body.get('error', '').lower()):
        fail('Apple refused a new distribution certificate: the account already has as many as it allows. In '
             'Certificates, Identifiers & Profiles > Certificates, revoke an old "Apple Distribution" one you no '
             f'longer use, then run again. ({body.get("error", "")})')
    if status != 201:
        explain(status, 'create a distribution certificate', body.get('error', ''))
    cert_id = body['data']['id']
    cert_der = base64.b64decode(body['data']['attributes']['certificateContent'])
    write_env('ASC_CERT_ID', cert_id)
    cert = os.path.join(TMP, 'dist_cert.cer')
    with open(cert, 'wb') as f:
        f.write(cert_der)

    # 3. The .p12 macOS imports: 3DES and SHA-1, which every macOS keychain reads. The password lives for this run.
    password = secrets.token_urlsafe(24)
    print(f'::add-mask::{password}')
    p12 = os.path.join(TMP, 'dist_cert.p12')
    pem = os.path.join(TMP, 'dist_cert.pem')
    openssl('x509', '-inform', 'DER', '-in', cert, '-out', pem)
    base = ['pkcs12', '-export', '-inkey', key, '-in', pem, '-out', p12, '-passout', f'pass:{password}',
            '-name', 'ARO AI CI']
    try:
        openssl(*base, '-certpbe', 'PBE-SHA1-3DES', '-keypbe', 'PBE-SHA1-3DES', '-macalg', 'sha1')
    except subprocess.CalledProcessError:
        openssl(*base)  # LibreSSL (macOS /usr/bin/openssl) already defaults to these.
    os.remove(key)
    write_env('IOS_DIST_CERT_PASSWORD', password)

    # 4. An App Store profile for the App ID with that certificate. It carries the App ID's capabilities
    #    (Sign in with Apple included), so the entitlements check after this still applies.
    name = f'ARO AI CI {os.environ.get("GITHUB_RUN_NUMBER", "local")}-{int(time.time())}'
    status, body = call(token, 'POST', '/v1/profiles', {'data': {
        'type': 'profiles',
        'attributes': {'name': name, 'profileType': 'IOS_APP_STORE'},
        'relationships': {
            'bundleId': {'data': {'type': 'bundleIds', 'id': bundle_resource}},
            'certificates': {'data': [{'type': 'certificates', 'id': cert_id}]},
        }}})
    if status != 201:
        explain(status, 'create a provisioning profile', body.get('error', ''))
    write_env('ASC_PROFILE_ID', body['data']['id'])
    write_env('IOS_PROVISION_PROFILE_NAME', body['data']['attributes']['name'])
    with open(os.path.join(TMP, 'profile.mobileprovision'), 'wb') as f:
        f.write(base64.b64decode(body['data']['attributes']['profileContent']))
    print(f'Made a distribution certificate ({cert_id}) and profile "{name}" for {bundle_id} with the API key.')


def cleanup():
    cert_id = os.environ.get('ASC_CERT_ID', '').strip()
    profile_id = os.environ.get('ASC_PROFILE_ID', '').strip()
    if not cert_id and not profile_id:
        print('Nothing to clean up.')
        return
    token = jwt(api_key_file())
    if profile_id:
        status, body = call(token, 'DELETE', f'/v1/profiles/{profile_id}')
        print(f'Deleted the run\'s profile.' if status in (200, 204, 404) else f'::warning::Could not delete profile {profile_id}: {body.get("error")}')
    if cert_id:
        status, body = call(token, 'DELETE', f'/v1/certificates/{cert_id}')
        print(f'Revoked the run\'s certificate.' if status in (200, 204, 404) else
              f'::warning::Could not revoke certificate {cert_id}: {body.get("error")}. Revoke it in Certificates, Identifiers & Profiles.')


def write_env(name, value):
    path = os.environ.get('GITHUB_ENV')
    if path:
        with open(path, 'a') as f:
            f.write(f'{name}={value}\n')
    os.environ[name] = value


if __name__ == '__main__':
    if len(sys.argv) != 2 or sys.argv[1] not in ('create', 'cleanup'):
        fail('Usage: asc_signing.py create|cleanup')
    create() if sys.argv[1] == 'create' else cleanup()
