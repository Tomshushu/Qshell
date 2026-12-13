#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Linux / 信创操作系统模拟服务 (SSH + SFTP)
模拟 Ubuntu 22.04 / 银河麒麟 Kylin V10 / 统信 UOS / CentOS 7
- 交互式终端 (ANSI 彩色 Bash, 命令提示符, ls/cat/top/uname/systemctl等)
- 非交互式命令解析 (适配 Tauri 系统监控与进程/服务/网络端口解析器)
- 动态 /proc/stat, /proc/meminfo, df, ps, systemctl, ss
- SFTP 虚拟文件系统
"""
import os
import socket
import threading
import time
import math
import random
import posixpath
import paramiko
from lib.base_ssh import GenericSSHServer, get_or_create_host_key
from lib.sftp_storage import VirtualFileSystem, MockSFTPServerInterface

DISTRO_PROFILES = {
    "ubuntu": {
        "id": "ubuntu",
        "name": "Ubuntu",
        "version": "22.04.4 LTS (Jammy Jellyfish)",
        "version_id": "22.04",
        "id_like": "debian",
        "pretty_name": "Ubuntu 22.04.4 LTS",
        "hostname": "ubuntu-mock-node",
        "uname": "Linux ubuntu-mock-node 5.15.0-107-generic #117-Ubuntu SMP Fri Apr 26 12:26:49 UTC 2024 x86_64 x86_64 x86_64 GNU/Linux",
        "short_uname": "Linux ubuntu-mock 5.15.0-107-generic #117-Ubuntu x86_64 GNU/Linux",
        "welcome_line": "Welcome to Ubuntu 22.04.4 LTS (GNU/Linux 5.15.0-107-generic x86_64)",
        "doc_url": "https://help.ubuntu.com",
        "mgmt_url": "https://landscape.canonical.com",
    },
    "alinux": {
        "id": "alinux",
        "name": "Alibaba Cloud Linux",
        "version": "3 (Soaring Falcon)",
        "version_id": "3",
        "id_like": "rhel fedora centos",
        "pretty_name": "Alibaba Cloud Linux 3 (Soaring Falcon)",
        "hostname": "ecs-alinux-prod-01",
        "uname": "Linux ecs-alinux-prod-01 5.10.134-16.2.al8.x86_64 #1 SMP x86_64 GNU/Linux",
        "short_uname": "Linux ecs-alinux-prod-01 5.10.134-16.2.al8.x86_64 GNU/Linux",
        "welcome_line": "Welcome to Alibaba Cloud Elastic Compute Service (Alibaba Cloud Linux 3)!",
        "doc_url": "https://help.aliyun.com/product/111881.html",
        "mgmt_url": "https://ecs.console.aliyun.com",
    },
    "debian": {
        "id": "debian",
        "name": "Debian GNU/Linux",
        "version": "12 (bookworm)",
        "version_id": "12",
        "id_like": "",
        "pretty_name": "Debian GNU/Linux 12 (bookworm)",
        "hostname": "debian-web-01",
        "uname": "Linux debian-web-01 6.1.0-21-amd64 #1 SMP PREEMPT_DYNAMIC Debian 6.1.90-1 x86_64 GNU/Linux",
        "short_uname": "Linux debian-web-01 6.1.0-21-amd64 x86_64 GNU/Linux",
        "welcome_line": "Welcome to Debian GNU/Linux 12 (bookworm) (Linux 6.1.0-21-amd64 x86_64)",
        "doc_url": "https://www.debian.org/doc/",
        "mgmt_url": "https://tracker.debian.org",
    },
    "centos": {
        "id": "centos",
        "name": "CentOS Linux",
        "version": "7 (Core)",
        "version_id": "7",
        "id_like": "rhel fedora",
        "pretty_name": "CentOS Linux 7 (Core)",
        "hostname": "centos-core-01",
        "uname": "Linux centos-core-01 3.10.0-1160.119.1.el7.x86_64 #1 SMP x86_64 GNU/Linux",
        "short_uname": "Linux centos-core-01 3.10.0-1160.119.1.el7.x86_64 GNU/Linux",
        "welcome_line": "Welcome to CentOS Linux 7 (Core) (Linux 3.10.0-1160.el7.x86_64)",
        "doc_url": "https://wiki.centos.org/",
        "mgmt_url": "https://access.redhat.com",
    },
    "rocky": {
        "id": "rocky",
        "name": "Rocky Linux",
        "version": "9.4 (Blue Onyx)",
        "version_id": "9.4",
        "id_like": "rhel centos fedora",
        "pretty_name": "Rocky Linux 9.4 (Blue Onyx)",
        "hostname": "rocky-db-01",
        "uname": "Linux rocky-db-01 5.14.0-427.18.1.el9_4.x86_64 #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux",
        "short_uname": "Linux rocky-db-01 5.14.0-427.18.1.el9_4.x86_64 GNU/Linux",
        "welcome_line": "Welcome to Rocky Linux 9.4 (Blue Onyx) (Linux 5.14.0-427.el9_4.x86_64)",
        "doc_url": "https://docs.rockylinux.org/",
        "mgmt_url": "https://rockylinux.org",
    },
    "tencentos": {
        "id": "tencentos",
        "name": "TencentOS Server",
        "version": "3.1 (Final)",
        "version_id": "3.1",
        "id_like": "rhel fedora centos",
        "pretty_name": "TencentOS Server 3.1 (Final)",
        "hostname": "cvm-tencentos-01",
        "uname": "Linux cvm-tencentos-01 5.4.119-19-0009.11 #1 SMP x86_64 GNU/Linux",
        "short_uname": "Linux cvm-tencentos-01 5.4.119-19-0009.11 x86_64 GNU/Linux",
        "welcome_line": "Welcome to Tencent Cloud CVM (TencentOS Server 3.1)",
        "doc_url": "https://cloud.tencent.com/document/product/213",
        "mgmt_url": "https://console.cloud.tencent.com",
    },
    "amzn": {
        "id": "amzn",
        "name": "Amazon Linux",
        "version": "2023",
        "version_id": "2023",
        "id_like": "fedora",
        "pretty_name": "Amazon Linux 2023.4.20240528",
        "hostname": "aws-ec2-al2023",
        "uname": "Linux aws-ec2-al2023 6.1.92-99.174.amzn2023.x86_64 #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux",
        "short_uname": "Linux aws-ec2-al2023 6.1.92-99.174.amzn2023.x86_64 GNU/Linux",
        "welcome_line": "Amazon Linux 2023 (AWS EC2 x86_64)",
        "doc_url": "https://docs.aws.amazon.com/linux/al2023/",
        "mgmt_url": "https://console.aws.amazon.com/ec2/",
    },
    "alpine": {
        "id": "alpine",
        "name": "Alpine Linux",
        "version": "3.20.0",
        "version_id": "3.20.0",
        "id_like": "",
        "pretty_name": "Alpine Linux v3.20",
        "hostname": "alpine-edge-01",
        "uname": "Linux alpine-edge-01 6.6.32-0-lts #1-Alpine SMP x86_64 Linux",
        "short_uname": "Linux alpine-edge-01 6.6.32-0-lts x86_64 Linux",
        "welcome_line": "Welcome to Alpine Linux 3.20 (Kernel 6.6.32-0-lts x86_64)",
        "doc_url": "https://wiki.alpinelinux.org/",
        "mgmt_url": "https://alpinelinux.org/",
    },
    "openeuler": {
        "id": "openeuler",
        "name": "openEuler",
        "version": "24.03 (LTS)",
        "version_id": "24.03",
        "id_like": "",
        "pretty_name": "openEuler 24.03 (LTS)",
        "hostname": "openeuler-node-01",
        "uname": "Linux openeuler-node-01 6.6.0-28.0.0.34.oe2403.x86_64 #1 SMP x86_64 GNU/Linux",
        "short_uname": "Linux openeuler-node-01 6.6.0-28.0.0.34.oe2403.x86_64 GNU/Linux",
        "welcome_line": "Welcome to openEuler 24.03 LTS (Kernel 6.6.0-28.0.0.34.oe2403.x86_64)",
        "doc_url": "https://docs.openeuler.org/",
        "mgmt_url": "https://www.openeuler.org/",
    },
    "kylin": {
        "id": "kylin",
        "name": "Kylin Linux Advanced Server",
        "version": "V10 (Lance)",
        "version_id": "V10",
        "id_like": "",
        "pretty_name": "Kylin Linux Advanced Server V10 (Lance)",
        "hostname": "kylin-v10-node",
        "uname": "Linux kylin-v10-node 4.19.90-52.22.v2207.ky10.x86_64 #1 SMP x86_64 GNU/Linux",
        "short_uname": "Linux kylin-v10-node 4.19.90-52.22.ky10.x86_64 GNU/Linux",
        "welcome_line": "Welcome to Kylin Linux Advanced Server V10 (Lance) x86_64",
        "doc_url": "https://www.kylinos.cn/",
        "mgmt_url": "https://www.kylinos.cn/",
    },
}

USER_TO_DISTRO = {
    "ubuntu": "ubuntu",
    "alinux": "alinux",
    "debian": "debian",
    "centos": "centos",
    "rocky": "rocky",
    "tencentos": "tencentos",
    "ec2-user": "amzn",
    "amzn": "amzn",
    "alpine": "alpine",
    "openeuler": "openeuler",
    "kylin": "kylin",
}

class LinuxMockServer:
    def __init__(self, host="0.0.0.0", port=2222, distro="ubuntu"):
        self.host = host
        self.port = port
        self.distro = distro
        self.fs = VirtualFileSystem(flavor="linux")
        self.users = {
            "root": "123456",
            "ubuntu": "123456",
            "alinux": "123456",
            "debian": "123456",
            "centos": "123456",
            "rocky": "123456",
            "tencentos": "123456",
            "ec2-user": "123456",
            "amzn": "123456",
            "alpine": "123456",
            "openeuler": "123456",
            "kylin": "123456",
            "test": "123456",
        }
        self.running = False
        self.server_sock = None
        self.thread = None
        self._start_time = time.time()

    def start(self):
        self.running = True
        self.server_sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.server_sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.server_sock.bind((self.host, self.port))
        self.server_sock.listen(50)
        self.thread = threading.Thread(target=self._listen_loop, daemon=True)
        self.thread.start()
        print(f"  [\033[32mRUNNING\033[0m] Linux ({self.distro}) SSH/SFTP -> {self.host}:{self.port} (root:123456)")

    def stop(self):
        self.running = False
        if self.server_sock:
            try:
                self.server_sock.close()
            except Exception:
                pass

    def _listen_loop(self):
        host_key = get_or_create_host_key()
        while self.running:
            try:
                client_sock, addr = self.server_sock.accept()
                t = threading.Thread(target=self._handle_client, args=(client_sock, addr, host_key), daemon=True)
                t.start()
            except Exception:
                if not self.running:
                    break

    def _handle_client(self, sock, addr, host_key):
        transport = paramiko.Transport(sock)
        transport.add_server_key(host_key)
        transport.set_subsystem_handler("sftp", paramiko.SFTPServer, MockSFTPServerInterface, self.fs)
        server = GenericSSHServer(self.users, self.fs, on_exec=self._handle_exec, on_shell=self._handle_shell)
        try:
            transport.start_server(server=server)
            while self.running and transport.is_active():
                chan = transport.accept(1)
        except Exception:
            pass

    def _get_dynamic_metrics(self):
        t = time.time()
        cpu_usage = 15.0 + math.sin(t / 10.0) * 10.0 + random.uniform(0, 5)  # 15%~30%
        cpu_idle = max(1, int(100 - cpu_usage))
        cpu_busy = 100 - cpu_idle
        
        mem_total_kb = 16384000  # 16GB
        mem_used_kb = int(mem_total_kb * (0.35 + math.sin(t / 30.0) * 0.1))  # 35%~45%
        mem_free_kb = mem_total_kb - mem_used_kb
        mem_avail_kb = int(mem_free_kb * 0.9)
        return cpu_busy, cpu_idle, mem_total_kb, mem_free_kb, mem_avail_kb

    def _resolve_profile(self, user):
        u = (user or "").strip().lower()
        key = USER_TO_DISTRO.get(u, self.distro)
        return DISTRO_PROFILES.get(key, DISTRO_PROFILES["ubuntu"])

    def _format_os_release(self, profile):
        lines = [
            f'NAME="{profile["name"]}"',
            f'VERSION="{profile["version"]}"',
            f'ID="{profile["id"]}"',
        ]
        if profile.get("id_like"):
            lines.append(f'ID_LIKE="{profile["id_like"]}"')
        lines.append(f'PRETTY_NAME="{profile["pretty_name"]}"')
        lines.append(f'VERSION_ID="{profile["version_id"]}"')
        return "\n".join(lines) + "\n"

    def _handle_exec(self, chan, cmd, user):
        time.sleep(0.02)
        cmd = cmd.strip()
        profile = self._resolve_profile(user)
        cpu_busy, cpu_idle, mem_total, mem_free, mem_avail = self._get_dynamic_metrics()
        uptime_sec = int(time.time() - self._start_time) + 360000

        output = ""
        # 0. 后端 targets/linux/metrics.rs 的 core 是「单条组合命令」，
        #    一次请求 /proc/stat、loadavg、meminfo、df、uname、os-release、uptime。
        #    必须一次性返回全部段落，否则 parser 拿不到 MemTotal，
        #    整次采集会被 metricsAvailable=false 判为不可用。
        if "cat /proc/stat" in cmd and "/proc/meminfo" in cmd and "df -Pk" in cmd:
            output = (
                f"cpu  {cpu_busy * 1000} 0 {cpu_busy * 200} {cpu_idle * 1000} 500 0 100 0 0 0\n"
                "0.15 0.22 0.18 1/100 500\n"
                f"MemTotal:       {mem_total} kB\n"
                f"MemFree:         {mem_free} kB\n"
                f"MemAvailable:    {mem_avail} kB\n"
                "Buffers:          256000 kB\n"
                "Cached:          4096000 kB\n"
                "SwapTotal:       2097152 kB\n"
                "SwapFree:        1572864 kB\n"
                "Filesystem     1024-blocks     Used Available Capacity Mounted on\n"
                "/dev/sda1       104857600 31457280  73400320      30% /\n"
                "/dev/sda2         1024000   204800    819200      20% /boot\n"
                "/dev/sdb1       524288000 157286400 367001600      30% /data\n"
                f"{profile['uname']}\n"
                f'PRETTY_NAME="{profile["pretty_name"]}"\n'
                f'NAME="{profile["name"]}"\n'
                f'ID="{profile["id"]}"\n'
                " 12:00:00 up 10 days, 4:20, 2 users, load average: 0.15, 0.22, 0.18\n"
                "::TCP_STATES::\n"
                "01\n0A\n"
            )

        # 0.1 /proc/diskstats（磁盘 IO 差分数据源）
        elif "/proc/diskstats" in cmd:
            output = (
                "   8       0 sda 12000 0 960000 3400 8000 0 640000 2100 0 5500 5500\n"
                "   8      16 sdb  4000 0 320000  900 2000 0 160000  600 0 1500 1500\n"
            )

        # 0.2 /proc/net/dev（累计字节随时间增长，差分后才有真实速率）
        elif "/proc/net/dev" in cmd:
            rx_bytes = int(time.time() * 2_000_000)
            tx_bytes = int(time.time() * 800_000)
            output = (
                "Inter-|   Receive                                                |  Transmit\n"
                " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n"
                f"  eth0: {rx_bytes} 120000 0 0 0 0 0 0 {tx_bytes} 90000 0 0 0 0 0 0\n"
                "    lo: 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n"
            )

        # 0.3 ps -eo state + /proc/mounts（进程状态计数与磁盘分类）
        elif "ps -eo state" in cmd:
            output = (
                "    120 S\n      2 R\n      1 Z\n      8 D\n"
                "::MOUNTS::\n"
                "/dev/sda1 / ext4 rw,relatime 0 0\n"
                "/dev/sda2 /boot ext4 rw,relatime 0 0\n"
                "/dev/sdb1 /data ext4 rw,relatime 0 0\n"
            )

        # 1. /proc/stat（逐条命令的兼容分支）
        elif "cat /proc/stat" in cmd or "/proc/stat" in cmd:
            output = f"cpu  {cpu_busy * 1000} 0 {cpu_busy * 200} {cpu_idle * 1000} 500 0 100 0 0 0\n"
            output += f"cpu0 {cpu_busy * 500} 0 {cpu_busy * 100} {cpu_idle * 500} 250 0 50 0 0 0\n"
            output += f"cpu1 {cpu_busy * 500} 0 {cpu_busy * 100} {cpu_idle * 500} 250 0 50 0 0 0\n"
            output += "intr 123456789\nctxt 987654321\nbtime 1700000000\nprocesses 45678\nprocs_running 2\nprocs_blocked 0\n"

        # 2. /proc/meminfo
        elif "cat /proc/meminfo" in cmd or "/proc/meminfo" in cmd:
            output = (
                f"MemTotal:       {mem_total} kB\n"
                f"MemFree:         {mem_free} kB\n"
                f"MemAvailable:    {mem_avail} kB\n"
                f"Buffers:          256000 kB\n"
                f"Cached:          4096000 kB\n"
                f"SwapTotal:       2097152 kB\n"
                f"SwapFree:        2097152 kB\n"
            )

        # 3. df -B1 或 df
        elif "df " in cmd or cmd == "df":
            output = (
                "Filesystem     1B-blocks        Used   Available Use% Mounted on\n"
                "/dev/sda1   107374182400 32212254720 75161927680  30% /\n"
                "/dev/sda2     1048576000   209715200   838860800  20% /boot\n"
                "/dev/sdb1   536870912000 161061273600 375809638400  30% /data\n"
            )

        # 4. ps 进程列表
        elif "ps " in cmd or cmd == "ps":
            output = (
                "  PID  PPID USER     %CPU %MEM STAT COMMAND         ARGS\n"
                "    1     0 root      0.0  0.1 Ss   systemd         /sbin/init\n"
                "    2     0 root      0.0  0.0 S    kthreadd        [kthreadd]\n"
                "  450     1 root      0.0  0.2 Ss   systemd-journal /lib/systemd/systemd-journald\n"
                "  890     1 root      0.1  0.3 Ss   sshd            /usr/sbin/sshd -D\n"
                " 1024     1 root      0.2  1.2 Ssl  dockerd         /usr/bin/dockerd -H fd://\n"
                " 1150     1 www-data  0.1  0.5 S    nginx           nginx: master process /usr/sbin/nginx\n"
                " 1151  1150 www-data  0.5  0.8 S    nginx           nginx: worker process\n"
                " 1200     1 mysql     1.2  4.5 Ssl  mysqld          /usr/sbin/mysqld\n"
                " 1340     1 redis     0.2  1.0 Ssl  redis-server    /usr/bin/redis-server 127.0.0.1:6379\n"
                " 1580     1 node      0.8  2.3 Sl   node            /opt/app/server.js\n"
                " 1900     1 root      0.4  1.5 Sl   python3         /opt/apps/worker.py\n"
            )

        # 5. systemctl / service 服务列表
        elif "systemctl" in cmd or "service" in cmd:
            output = (
                "  UNIT                            LOAD   ACTIVE SUB     DESCRIPTION\n"
                "  cron.service                    loaded active running Regular background program processing daemon\n"
                "  docker.service                  loaded active running Docker Application Container Engine\n"
                "  mysql.service                   loaded active running MySQL Community Server\n"
                "  nginx.service                   loaded active running A high performance web server\n"
                "  redis-server.service            loaded active running Advanced key-value store\n"
                "  ssh.service                     loaded active running OpenBSD Secure Shell server\n"
                "  systemd-journald.service        loaded active running Journal Service\n"
                "  ufw.service                     loaded active exited  Uncomplicated firewall\n"
            )

        # 6. ss / netstat 端口列表
        elif "ss " in cmd or "netstat" in cmd:
            output = (
                "State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process\n"
                "LISTEN 0      128          0.0.0.0:22         0.0.0.0:*     users:((\"sshd\",pid=890,fd=3))\n"
                "LISTEN 0      511          0.0.0.0:80         0.0.0.0:*     users:((\"nginx\",pid=1150,fd=6))\n"
                "LISTEN 0      511          0.0.0.0:443        0.0.0.0:*     users:((\"nginx\",pid=1150,fd=7))\n"
                "LISTEN 0      128        127.0.0.1:3306       0.0.0.0:*     users:((\"mysqld\",pid=1200,fd=22))\n"
                "LISTEN 0      511        127.0.0.1:6379       0.0.0.0:*     users:((\"redis-server\",pid=1340,fd=6))\n"
                "LISTEN 0      128          0.0.0.0:8080       0.0.0.0:*     users:((\"node\",pid=1580,fd=18))\n"
            )

        # 7. os-release & uname
        elif "os-release" in cmd or "issue" in cmd:
            output = self._format_os_release(profile)
        elif "uname" in cmd:
            output = f"{profile['uname']}\n"
        elif "hostname" in cmd:
            output = f"{profile['hostname']}\n"
        elif "uptime" in cmd:
            output = f" 12:00:00 up 10 days, 4:20, 2 users, load average: 0.15, 0.22, 0.18\n"
        elif "whoami" in cmd:
            output = f"{user}\n"
        elif "id" in cmd:
            output = f"uid=0({user}) gid=0({user}) groups=0({user})\n"
        else:
            output = f"Executed: {cmd}\nStatus: OK\n"

        chan.sendall(output.encode("utf-8"))
        chan.send_exit_status(0)
        chan.close()

    def _handle_shell(self, chan, user):
        time.sleep(0.02)
        profile = self._resolve_profile(user)
        banner = (
            f"\033[1;32m{profile['welcome_line']}\033[0m\r\n"
            f" * Documentation:  {profile['doc_url']}\r\n"
            f" * Management:     {profile['mgmt_url']}\r\n"
            f" * System Load:    0.15, 0.22, 0.18 | Memory: 35% | IP: {self.host}\r\n\r\n"
        )
        chan.sendall(banner.encode("utf-8"))
        prompt_char = "#" if user in ("root", "kylin") else "$"
        prompt = f"\033[1;32m{user}@{profile['hostname']}\033[0m:\033[1;34m~\033[0m{prompt_char} "
        chan.sendall(prompt.encode("utf-8"))

        buf = ""
        while self.running:
            try:
                data = chan.recv(1024)
                if not data:
                    break
            except Exception:
                break

            for b in data:
                char = chr(b)
                if char in ("\r", "\n"):
                    chan.sendall(b"\r\n")
                    cmd = buf.strip()
                    buf = ""
                    if cmd == "exit":
                        chan.sendall(b"logout\r\n")
                        chan.close()
                        return
                    elif cmd == "clear":
                        chan.sendall(b"\033[2J\033[H")
                    elif cmd:
                        self._exec_shell_cmd(chan, cmd, user)
                    chan.sendall(prompt.encode("utf-8"))
                elif b == 127 or b == 8:  # Backspace
                    if len(buf) > 0:
                        buf = buf[:-1]
                        chan.sendall(b"\b \b")
                elif b == 3:  # Ctrl+C
                    chan.sendall(b"^C\r\n")
                    buf = ""
                    chan.sendall(prompt.encode("utf-8"))
                elif b == 4:  # Ctrl+D
                    chan.sendall(b"exit\r\n")
                    chan.close()
                    return
                elif 32 <= b <= 126:
                    buf += char
                    chan.sendall(bytes([b]))

    def _exec_shell_cmd(self, chan, cmd, user):
        parts = cmd.split()
        op = parts[0].lower()
        if op == "ls":
            out = "\033[1;34mbin\033[0m   \033[1;34metc\033[0m   \033[1;34mhome\033[0m   \033[1;34mopt\033[0m   \033[1;34mroot\033[0m   \033[1;34mvar\033[0m   \033[1;32mdeploy.sh\033[0m   welcome.txt\r\n"
        elif op == "pwd":
            out = "/root\r\n"
        elif op == "whoami":
            out = f"{user}\r\n"
        elif op == "uname":
            profile = self._resolve_profile(user)
            out = f"{profile['short_uname']}\r\n"
        elif op == "cat":
            if len(parts) > 1 and "welcome" in parts[1]:
                out = "Welcome to Qshell Mock Suite!\r\nAll features (PTY, SFTP, Sysinfo) are operational.\r\n"
            elif len(parts) > 1 and "os-release" in parts[1]:
                profile = self._resolve_profile(user)
                out = self._format_os_release(profile)
            else:
                out = f"[cat] File contents of {parts[1] if len(parts) > 1 else ''}\r\n"
        elif op in ("top", "htop"):
            out = "top - 12:00:00 up 10 days,  2 users,  load average: 0.15, 0.22, 0.18\r\nTasks: 120 total,   1 running, 119 sleeping,   0 stopped,   0 zombie\r\n%Cpu(s):  3.2 us,  1.0 sy,  0.0 ni, 95.8 id,  0.0 wa,  0.0 hi,  0.0 si\r\nMiB Mem :  16000.0 total,   9800.0 free,   5200.0 used,   1000.0 buff/cache\r\n"
        elif op == "df":
            out = "Filesystem     1K-blocks      Used Available Use% Mounted on\r\n/dev/sda1      104857600  31457280  73400320  30% /\r\n/dev/sdb1      524288000 157286400 367001600  30% /data\r\n"
        elif op == "free":
            out = "               total        used        free      shared  buff/cache   available\r\nMem:        16384000     5734400     8601600      128000     2048000     9830400\r\nSwap:        2097152           0     2097152\r\n"
        elif op == "ps":
            out = "  PID TTY          TIME CMD\r\n 1243 pts/0    00:00:00 bash\r\n 2450 pts/0    00:00:00 ps\r\n"
        elif op == "ping":
            target = parts[1] if len(parts) > 1 else "127.0.0.1"
            out = f"PING {target} ({target}) 56(84) bytes of data.\r\n64 bytes from {target}: icmp_seq=1 ttl=64 time=0.042 ms\r\n64 bytes from {target}: icmp_seq=2 ttl=64 time=0.038 ms\r\n"
        else:
            out = f"bash: {cmd}: command executed successfully\r\n"
        chan.sendall(out.replace("\n", "\r\n").encode("utf-8"))
