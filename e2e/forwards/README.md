# 端口转发 E2E

真实启动 Electron（走 `out/` 构建产物、隔离 profile、默认静默），用可控假 ssh
`fake-ssh.mjs` 替代系统 ssh：它会解析 `-L/-D/-R`、真实监听并转发 TCP、记录 argv 供断言，
因此能在没有真实 SSH 服务器的环境里验证「界面 → IPC → 规则持久化 → 子进程 → 真实流量」。

```bash
npm run test:e2e:forwards         # 构建后跑全部
npm run test:e2e:forwards:only    # 不重新构建，只跑用例
node e2e/forwards/run.mjs --filter local-traffic
node e2e/forwards/run.mjs --list
```

覆盖：新建规则与配置持久化、使用说明浮层、重启不自启；SSH 主机输入与测试连接同一行，标题后的图标说明可填 Host 或 user@host；两个勾选同一行且各占一半，说明默认收起、悬停图标才展开；
-L/-D/-R 真实流量与参数断言；认证失败与端口占用错误；0.0.0.0 确认与表单校验；退出/崩溃残留清理。
真实 SSH 主机的握手/密钥行为仍需手工冒烟。
