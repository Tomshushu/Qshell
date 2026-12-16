#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把明文预设 mock_servers_preset.json 加密为 Qshell「Qshell 备份」格式 (sw-ce-export v1)。

注意：本脚本仅用于演示「Qshell 备份」的导入格式，并非保密措施。
口令 Qshell@123 硬编码在本脚本中且公开，私钥内容本身也已包含在同一目录的明文预设里。
"""
import os
import json
import time
import argparse

from argon2.low_level import hash_secret_raw, Type
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
DEFAULT_SOURCE = os.path.join(SCRIPT_DIR, "mock_servers_preset.json")
DEFAULT_OUT = os.path.join(SCRIPT_DIR, "mock_servers_preset.encrypted.json")

DEFAULT_PASSWORD = "Qshell@123"
M_COST, T_COST, P_COST = 65536, 3, 1  # 与 crypto.rs EXPORT_*_COST 一致
GROUP_PATH = ["模拟服务器"]


def to_export_server(p):
    """预设 -> crypto 载荷中的 ExportServer（camelCase，protocols 为 JSON 字符串）"""
    s = {
        "name": p["name"],
        "host": p["host"],
        "port": p["port"],
        "username": p["username"],
        "authType": p["authType"],
        "tags": p.get("tags", []),
        "notes": p.get("notes"),
        "connectionTimeout": 30,
        "favorite": bool(p.get("favorite", False)),
        "osType": p.get("osType"),
        "osInfo": p.get("osInfo"),
        "targetType": p.get("targetType", "linux"),
        "protocol": p.get("protocol", "ssh"),
        "protocols": json.dumps(p.get("protocols", ["ssh"])),
        "rdpPort": p.get("rdpPort", 3389),
        "vncPort": p.get("vncPort", 5900),
        "bmcPort": p.get("bmcPort", 443),
        "bmcAllowInvalidCerts": bool(p.get("bmcAllowInvalidCerts", False)),
        "groupPath": GROUP_PATH,
    }
    if p.get("bmcAllowInvalidCerts"):
        s["tlsAllowInvalidCerts"] = True
    for key in ("password", "privateKeyPath", "privateKeyPassphrase", "certificatePath",
                "privateKeyContent", "certificateContent"):
        if p.get(key):
            s[key] = p[key]
    return {k: v for k, v in s.items() if v is not None}


def encrypt(plaintext: str, password: str) -> dict:
    salt = os.urandom(16)
    key = hash_secret_raw(password.encode("utf-8"), salt, time_cost=T_COST, memory_cost=M_COST,
                          parallelism=P_COST, hash_len=32, type=Type.ID, version=19)
    nonce = os.urandom(12)
    ct = AESGCM(key).encrypt(nonce, plaintext.encode("utf-8"), None)
    return {
        "algorithm": "argon2id",
        "salt": salt.hex(),
        "mCost": M_COST,
        "tCost": T_COST,
        "pCost": P_COST,
        "nonce": nonce.hex(),
        "payload": ct.hex(),
    }


def build_envelope(servers, password):
    payload = json.dumps(servers, ensure_ascii=False)
    return {
        "format": "sw-ce-export",
        "version": 1,
        "exportedAt": int(time.time() * 1000),
        "count": len(servers),
        "crypto": encrypt(payload, password),
    }


def encrypt_file(source=DEFAULT_SOURCE, out=DEFAULT_OUT, password=DEFAULT_PASSWORD):
    """读取磁盘上实际存在的明文预设，逐字段转换后加密写出。"""
    with open(source, "r", encoding="utf-8") as f:
        presets = json.load(f)
    servers = [to_export_server(p) for p in presets]
    envelope = build_envelope(servers, password)
    with open(out, "w", encoding="utf-8") as f:
        json.dump(envelope, f, ensure_ascii=False, indent=2)
    print(f"Encrypted {len(servers)} presets ({source}) -> {out}")
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", default=DEFAULT_SOURCE, help="明文预设 JSON 路径")
    ap.add_argument("--password", default=DEFAULT_PASSWORD)
    ap.add_argument("--out", default=DEFAULT_OUT)
    args = ap.parse_args()

    encrypt_file(args.source, args.out, args.password)
    print(f"Export password: {args.password}")
    print("注意: 此加密仅用于格式演示，不是保密措施（口令公开且私钥已在明文预设中）。")


if __name__ == "__main__":
    main()
