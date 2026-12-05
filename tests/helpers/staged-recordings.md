# staged 回放样本

`tests/e2e/recorded-model-planning.spec.ts` 默认使用明确标为 `synthetic` 的合成样本，经过真实的需求整理、确认、骨架、逐日生成与持久化接口。该测试不代表真实模型验证，不读取用户配置或付费 Key。

`SERENDIPITY_LIVE_AI_RECORDING` 可指向 `test-data/...` 目录，其中必须包含 `staged-recording.json`：

```json
{
  "formatVersion": 1,
  "protocol": "staged",
  "provenance": "live-model",
  "model": "实际使用的模型名称",
  "originalRequest": "脱敏后的旅行原话",
  "raw": {
    "extraction": "需求整理阶段的完整 JSON 响应文本",
    "skeleton": "成功通过验证的骨架 JSON 响应文本",
    "days": ["第1天成功响应文本", "第2天成功响应文本"]
  },
  "expected": { "dayTitles": [["第1天活动名称"], ["第2天活动名称"]] }
}
```

录制前去除凭据、真实姓名、电话、住址和票号，不能将合成响应标成 `live-model`。保留完整攻略文字与模型返回结构；若真实运行曾重试，此夹具保存各阶段最终成功响应，原始尝试与诊断另存脱敏专项记录。旧版单次生成的 `live-raw-N.txt` 不符合 staged 契约，不再静默回退。

每次回放会保存带来源标记的可复用 manifest、桌面/手机截图和保存后的计划。默认合成样本也可复制到隔离录制目录，使用同一环境变量验证目录读取模式；仍须标注为合成回放。
