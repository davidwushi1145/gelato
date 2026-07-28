# Gelato 中文概览

**Gelato: Global Evidence, Local Actions for Jurisdiction-Aware Longitudinal
Oncology Decision Support** 是一个面向纵向肿瘤决策支持研究的工程预览框架。

Gelato 将系统拆分为四个受审计阶段：证据约束的患者状态构建、仅生成候选项的
干预规划、临床安全审查，以及最终核验和临床人员审核包构建。缺少可信引用、
证据绑定、策略版本或 host capability 时，流程必须 fail closed。

> 本项目仅供研究与临床人员审核，不用于诊断、治疗或自动下医嘱，也不代表已达到
> 生产、隐私合规、医疗器械或真实医院部署要求。

## 快速开始

需要 Node.js `>=22.19.0`：

```bash
npm ci
npm run build
npm run demo:synthetic
```

演示仅包含两个完全虚构的病例，不需要网络、API Key、数据库、真实模型或临床数据。
完整的公开发布门禁为：

```bash
npm run verify:public
```

英文文档是对外规范的权威版本：

- [文档入口](docs/README.md)
- [架构](docs/architecture.md)
- [安全边界](docs/safety.md)
- [数据治理与隐私](docs/data-governance.md)
- [能力与限制](docs/limitations.md)
- [ONCOLOOP 到 Gelato 迁移](docs/migration.md)

Gelato 自有代码采用 MIT License；上游 fork 与第三方归属见
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

项目治理与支持：

- [安全报告](SECURITY.md)与[普通问题支持](SUPPORT.md)
- [贡献指南](CONTRIBUTING.md)与[行为准则](CODE_OF_CONDUCT.md)
- [MIT License](LICENSE)、[变更记录](CHANGELOG.md)与[引用信息](CITATION.cff)
