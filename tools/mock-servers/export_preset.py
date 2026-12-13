#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
生成可直接导入 Qshell 客户端的预置服务器配置列表 (JSON)
支持密码、免密私钥、加密私钥 (Passphrase)、现代 Ed25519、OpenSSH 证书等认证模式。
"""
import os
import sys
import json
import time

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
# tools/mock-servers -> tools -> 仓库根目录
REPO_ROOT = os.path.dirname(os.path.dirname(SCRIPT_DIR))
# 写入预设 JSON 时统一使用仓库相对路径，避免把本机绝对路径固化到产物里
CERTS_REL_DIR = "tools/mock-servers/certs"


def get_certs_dir():
    """返回写入预设使用的证书目录（仓库相对路径形式）。"""
    return CERTS_REL_DIR


def _resolve_local_path(path):
    """将仓库相对路径解析为基于脚本位置的绝对路径（仅用于本地读取文件）。"""
    return path if os.path.isabs(path) else os.path.join(REPO_ROOT, path)


def read_file_safe(path):
    """读取证书/私钥内容；失败时向 stderr 明确告警，但保持返回空串的契约。"""
    local_path = _resolve_local_path(path)
    if not os.path.exists(local_path):
        print(f"[WARN] 证书/私钥文件不存在: {local_path}", file=sys.stderr)
        return ""
    try:
        with open(local_path, "r", encoding="utf-8") as f:
            return f.read()
    except Exception as e:
        print(f"[WARN] 读取证书/私钥文件失败: {local_path} -> {e}", file=sys.stderr)
        return ""

def build_presets():
    certs_dir = get_certs_dir()
    now = int(time.time() * 1000)

    rsa_key_path = f"{certs_dir}/id_rsa_test"
    rsa_pass_path = f"{certs_dir}/id_rsa_passphrase"
    ed25519_key_path = f"{certs_dir}/id_ed25519_test"
    cert_path = f"{certs_dir}/id_ed25519_test-cert.pub"

    # 每个文件只读一次，避免同一文件缺失时产生重复告警
    rsa_key_content = read_file_safe(rsa_key_path)
    rsa_pass_content = read_file_safe(rsa_pass_path)
    ed25519_content = read_file_safe(ed25519_key_path)
    cert_content = read_file_safe(cert_path)

    presets = [
        # 1. Ubuntu 22.04 LTS (密码认证)
        {
            "id": "mock-ubuntu-01",
            "name": "🌟 生产 Web 集群 (Ubuntu 22.04 LTS)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "root",
            "authType": "password",
            "password": "123456",
            "targetType": "linux",
            "osType": "ubuntu",
            "osInfo": "Ubuntu 22.04.4 LTS | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["模拟环境", "Ubuntu", "密码认证"],
            "notes": "Ubuntu 22.04 LTS 模拟机：支持 /proc/stat, /proc/meminfo, df, ps, systemctl, ss, SFTP 虚拟文件系统",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 2. Alibaba Cloud Linux 3 (RSA 私钥免密认证)
        {
            "id": "mock-alinux-rsa-key",
            "name": "🔑 阿里云 ECS 节点 (Alibaba Cloud Linux 3)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "alinux",
            "authType": "privateKey",
            "privateKeyPath": rsa_key_path,
            "privateKeyContent": rsa_key_content,
            "targetType": "linux",
            "osType": "alinux",
            "osInfo": "Alibaba Cloud Linux 3 (Soaring Falcon) | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["模拟环境", "阿里云", "RSA密钥", "免密认证"],
            "notes": f"Alibaba Cloud Linux 3 (RSA 2048 免密认证)，私钥文件: {rsa_key_path}",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 3. Debian 12 Bookworm (RSA 加密私钥认证)
        {
            "id": "mock-debian-passphrase-key",
            "name": "🔐 核心网关节点 (Debian 12 Bookworm)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "debian",
            "authType": "privateKey",
            "privateKeyPath": rsa_pass_path,
            "privateKeyPassphrase": "Secret@123",
            "privateKeyContent": rsa_pass_content,
            "targetType": "linux",
            "osType": "debian",
            "osInfo": "Debian GNU/Linux 12 (bookworm) | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["模拟环境", "Debian", "加密密钥", "Passphrase"],
            "notes": f"Debian 12 模拟机 (AES 加密私钥，口令: Secret@123)，私钥路径: {rsa_pass_path}",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 4. Rocky Linux 9.4 (Ed25519 椭圆曲线密钥认证)
        {
            "id": "mock-rocky-ed25519-key",
            "name": "⚡ 数据库主节点 (Rocky Linux 9.4)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "rocky",
            "authType": "privateKey",
            "privateKeyPath": ed25519_key_path,
            "privateKeyContent": ed25519_content,
            "targetType": "linux",
            "osType": "rocky",
            "osInfo": "Rocky Linux 9.4 (Blue Onyx) | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["模拟环境", "Rocky", "Ed25519", "椭圆曲线"],
            "notes": f"Rocky Linux 9.4 (Ed25519 现代签名密钥)，私钥路径: {ed25519_key_path}",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 5. CentOS 7.9 (OpenSSH 用户证书认证)
        {
            "id": "mock-centos-cert",
            "name": "📜 传统业务节点 (CentOS 7.9 Core)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "centos",
            "authType": "certificate",
            "privateKeyPath": ed25519_key_path,
            "certificatePath": cert_path,
            "privateKeyContent": ed25519_content,
            "certificateContent": cert_content,
            "targetType": "linux",
            "osType": "centos",
            "osInfo": "CentOS Linux 7 (Core) | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["模拟环境", "CentOS", "OpenSSH证书", "CA认证"],
            "notes": f"CentOS 7.9 (CA 签发 OpenSSH 用户证书认证)，证书路径: {cert_path}",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 6. TencentOS Server 3.1 (密码认证)
        {
            "id": "mock-tencentos-01",
            "name": "☁️ 腾讯云 CVM 实例 (TencentOS Server 3.1)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "tencentos",
            "authType": "password",
            "password": "123456",
            "targetType": "linux",
            "osType": "tencentos",
            "osInfo": "TencentOS Server 3.1 (Final) | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["模拟环境", "腾讯云", "TencentOS"],
            "notes": "TencentOS Server 3.1 云主机模拟节点",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 7. Amazon Linux 2023 (AWS EC2)
        {
            "id": "mock-amzn-01",
            "name": "☁️ AWS EC2 实例 (Amazon Linux 2023)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "ec2-user",
            "authType": "password",
            "password": "123456",
            "targetType": "linux",
            "osType": "amzn",
            "osInfo": "Amazon Linux 2023.4.20240528 | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["模拟环境", "AWS", "Amazon Linux"],
            "notes": "Amazon Linux 2023 (AWS EC2) 模拟节点",
            "favorite": False,
            "createdAt": now,
            "updatedAt": now,
        },
        # 8. Alpine Linux 3.20 (轻量容器宿主)
        {
            "id": "mock-alpine-01",
            "name": "🏔️ 边缘容器节点 (Alpine Linux 3.20)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "alpine",
            "authType": "password",
            "password": "123456",
            "targetType": "linux",
            "osType": "alpine",
            "osInfo": "Alpine Linux v3.20 | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["模拟环境", "Alpine", "轻量容器"],
            "notes": "Alpine Linux v3.20 轻量容器节点模拟机",
            "favorite": False,
            "createdAt": now,
            "updatedAt": now,
        },
        # 9. 信创服务器 (保留 1 个经典代表: 银河麒麟 Kylin V10)
        {
            "id": "mock-kylin-01",
            "name": "🇨🇳 信创服务器 (银河麒麟 Kylin V10)",
            "host": "127.0.0.1",
            "port": 2222,
            "username": "kylin",
            "authType": "password",
            "password": "123456",
            "targetType": "xinchuang",
            "osType": "kylin",
            "osInfo": "Kylin Linux Advanced Server V10 (Lance) | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["信创", "银河麒麟", "Linux"],
            "notes": "信创操作系统模拟机 (银河麒麟 Kylin V10)",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 10. Windows Server
        {
            "id": "mock-win-01",
            "name": "🪟 Windows Server 2022 Datacenter",
            "host": "127.0.0.1",
            "port": 2223,
            "username": "Administrator",
            "authType": "password",
            "password": "Admin@123",
            "targetType": "windows",
            "osType": "windows",
            "osInfo": "Windows Server 2022 Datacenter | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh", "rdp"],
            "rdpPort": 3389,
            "tags": ["模拟环境", "Windows", "PowerShell"],
            "notes": "Windows OpenSSH 模拟机：支持 PowerShell Get-Process, Get-Service, Get-Volume, C:/ 盘符 SFTP",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 11. 华为交换机
        {
            "id": "mock-switch-huawei",
            "name": "🌐 华为核心交换机 (Huawei CloudEngine)",
            "host": "127.0.0.1",
            "port": 2323,
            "username": "admin",
            "authType": "password",
            "password": "admin@123",
            "targetType": "network",
            "osType": "network",
            "osInfo": "Huawei CloudEngine VRP | Network",
            "protocol": "telnet",
            "protocols": ["telnet", "ssh"],
            "tags": ["网络设备", "华为", "Telnet"],
            "notes": "华为 VRP 交换机：支持 <Huawei> 提示符, display version/interface, Telnet IAC 协商",
            "favorite": False,
            "createdAt": now,
            "updatedAt": now,
        },
        # 12. 思科路由器
        {
            "id": "mock-switch-cisco",
            "name": "🌐 思科核心路由器 (Cisco Catalyst)",
            "host": "127.0.0.1",
            "port": 2224,
            "username": "admin",
            "authType": "password",
            "password": "admin@123",
            "targetType": "network",
            "osType": "network",
            "osInfo": "Cisco Catalyst IOS | Network",
            "protocol": "ssh",
            "protocols": ["ssh", "telnet"],
            "tags": ["网络设备", "思科", "SSH"],
            "notes": "思科 IOS 路由器：支持 Router# 提示符, show version, show ip int brief",
            "favorite": False,
            "createdAt": now,
            "updatedAt": now,
        },
        # 13. Dell iDRAC9 带外
        {
            "id": "mock-bmc-dell",
            "name": "🌟 Dell PowerEdge R750 (iDRAC9 带外)",
            "host": "127.0.0.1",
            "port": 8443,
            "bmcPort": 8443,
            "bmcAllowInvalidCerts": True,
            "username": "root",
            "authType": "password",
            "password": "calvin",
            "targetType": "bmc",
            "osType": "bmc",
            "osInfo": "Dell PowerEdge R750 (iDRAC9) | BMC",
            "protocol": "redfish",
            "protocols": ["redfish"],
            "tags": ["带外管理", "BMC", "Dell", "iDRAC"],
            "notes": "Dell iDRAC9 Redfish 带外管理：支持开机引导项设定 (Boot Override)、动态温度/风扇/功耗、SEL 日志",
            "favorite": True,
            "createdAt": now,
            "updatedAt": now,
        },
        # 14. HPE iLO5 带外
        {
            "id": "mock-bmc-hpe",
            "name": "🌟 HPE ProLiant DL380 Gen10 (iLO5 带外)",
            "host": "127.0.0.1",
            "port": 8444,
            "bmcPort": 8444,
            "bmcAllowInvalidCerts": True,
            "username": "Administrator",
            "authType": "password",
            "password": "Admin@123",
            "targetType": "bmc",
            "osType": "bmc",
            "osInfo": "HPE ProLiant DL380 Gen10 (iLO5) | BMC",
            "protocol": "redfish",
            "protocols": ["redfish"],
            "tags": ["带外管理", "BMC", "HPE", "iLO"],
            "notes": "HPE iLO5 Redfish 带外管理",
            "favorite": False,
            "createdAt": now,
            "updatedAt": now,
        },
        # 15. 运维跳板机 (RHEL 9)
        {
            "id": "mock-bastion-jump",
            "name": "🛡️ 运维跳板机 (Red Hat Enterprise Linux 9)",
            "host": "127.0.0.1",
            "port": 2225,
            "username": "jumpuser",
            "authType": "password",
            "password": "jump123",
            "targetType": "linux",
            "osType": "redhat",
            "osInfo": "Red Hat Enterprise Linux 9.4 (Plow) | x86_64",
            "protocol": "ssh",
            "protocols": ["ssh"],
            "tags": ["跳板机", "RHEL", "代理网关"],
            "notes": "RHEL 9 SSH 跳板机：支持端口转发与代理穿透",
            "favorite": False,
            "createdAt": now,
            "updatedAt": now,
        },
    ]
    return presets

def export_json(dest_path=None):
    # 默认写到脚本所在目录的绝对路径，避免从仓库根目录执行时写错位置
    if dest_path is None:
        dest_path = os.path.join(SCRIPT_DIR, "mock_servers_preset.json")
    presets = build_presets()
    with open(dest_path, "w", encoding="utf-8") as f:
        json.dump(presets, f, ensure_ascii=False, indent=2)
    print(f"Exported {len(presets)} mock server presets to {dest_path}")

if __name__ == "__main__":
    export_json()
