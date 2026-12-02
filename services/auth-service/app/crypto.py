"""Password hashing (scrypt, stdlib) and RS256 JWT signing with a JWKS endpoint."""
import base64
import hashlib
import hmac
import json
import os
import secrets
import time
import uuid
from pathlib import Path

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from jwt.algorithms import RSAAlgorithm

SCRYPT_N, SCRYPT_R, SCRYPT_P = 2**14, 8, 1


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=64)
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${salt.hex()}${digest.hex()}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        _, n, r, p, salt_hex, digest_hex = encoded.split("$")
        digest = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt_hex), n=int(n), r=int(r), p=int(p), dklen=64)
        return hmac.compare_digest(digest.hex(), digest_hex)
    except (ValueError, TypeError):
        return False


# Dummy hash used to equalise timing when the email does not exist (prevents user enumeration).
DUMMY_HASH = hash_password(secrets.token_urlsafe(16))


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


class KeyStore:
    """Loads (or creates on first run) an RSA key pair. Private key never leaves this service."""

    def __init__(self, key_dir: str):
        path = Path(key_dir)
        path.mkdir(parents=True, exist_ok=True)
        priv_file = path / "jwt_private.pem"
        if not priv_file.exists():
            key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
            priv_file.write_bytes(key.private_bytes(
                serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
            try:
                os.chmod(priv_file, 0o600)
            except OSError:
                pass
        self.private_key = serialization.load_pem_private_key(priv_file.read_bytes(), password=None)
        self.public_key = self.private_key.public_key()
        der = self.public_key.public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
        self.kid = base64.urlsafe_b64encode(hashlib.sha256(der).digest()[:12]).decode().rstrip("=")

    def jwks(self) -> dict:
        jwk = json.loads(RSAAlgorithm.to_jwk(self.public_key))
        jwk.update({"kid": self.kid, "use": "sig", "alg": "RS256"})
        return {"keys": [jwk]}

    def issue_access_token(self, user: dict, ttl: int, issuer: str, audience: str) -> str:
        now = int(time.time())
        claims = {
            "sub": user["id"], "email": user["email"], "role": user["role"], "name": user["full_name"],
            "iss": issuer, "aud": audience, "iat": now, "nbf": now, "exp": now + ttl, "jti": str(uuid.uuid4()),
        }
        return jwt.encode(claims, self.private_key, algorithm="RS256", headers={"kid": self.kid})

    def decode(self, token: str, issuer: str, audience: str) -> dict:
        return jwt.decode(token, self.public_key, algorithms=["RS256"], issuer=issuer, audience=audience)
