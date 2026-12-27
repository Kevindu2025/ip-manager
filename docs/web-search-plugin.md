# Web Search Plugin

**文件**: `web-search-1.0.0.tar.gz`

## 功能

在侧边栏「插件」分组下添加「网页搜索」菜单项，打开后提供：

- 搜索引擎选择（Bing / Google / DuckDuckGo / 百度 / 搜狗 / 360 搜索）
- 搜索关键词输入框
- 快捷搜索按钮（常见技术关键词）
- 搜索结果在新标签页打开

## 安装

1. 进入系统 → **插件管理** (`/plugins`)
2. 点击「安装插件」
3. 选择 `web-search-1.0.0.tar.gz`
4. 安装后侧边栏「插件」分组下出现「网页搜索」菜单

## 结构

```
web-search-1.0.0.tar.gz
├── plugin.json              # 插件清单
└── frontend/
    └── index.html           # 搜索页面（完整前端，无后端依赖）
```

## 开发

修改 `frontend/index.html` 后重新打包：

```bash
tar -czf web-search-1.0.0.tar.gz web-search/
```
