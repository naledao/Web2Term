'use client'

import { useState } from 'react'

const tools = [
  {
    name: 'Git',
    title: '让代码改动和对话并排显示',
    text: '在本机或 SSH 项目里查看文件差异、提交记录和分支图。对照 AI 的解释，逐行复核改动。',
    note: 'Git 面板只读，提交和切换分支通过终端操作。设备连接暂不支持 Git 面板。',
    caption: 'main  /  src/api.ts',
    preview: (
      <pre><code>{'  1   const options = {\n'}<span className="removed">- 2     timeoutMs: 10000,</span><span className="added">+ 2     timeoutMs: 3000,</span>{'  3   }'}</code></pre>
    ),
  },
  {
    name: 'MySQL',
    title: '从表结构查到具体一行数据',
    text: '搜索表名和注释，查看数据与 DDL，按主键编辑字段，或执行单条 SQL。需要对照环境时，可以导出表结构。',
    note: '查询最多展示 200 行。编辑和删除直接写入数据库，写入范围不受展示行数限制。',
    caption: 'app  /  projects',
    preview: (
      <>
        <code className="query">SELECT * FROM projects LIMIT 2</code>
        <table aria-label="项目数据示例">
          <thead><tr><th>id</th><th>name</th><th>environment</th></tr></thead>
          <tbody>
            <tr><td>1</td><td>web-app</td><td>staging</td></tr>
            <tr><td>2</td><td>worker</td><td>production</td></tr>
          </tbody>
        </table>
      </>
    ),
  },
  {
    name: 'Redis',
    title: '看看缓存里实际存了什么',
    text: '按键名搜索，检查数据类型和剩余有效期。遇到一长串 JSON，可以直接格式化再阅读。',
    note: 'Redis 面板只读，分批加载键和值。目前不支持 Redis Cluster。',
    caption: 'DB 0  /  app:config',
    preview: (
      <>
        <code className="query">String · TTL 3600s</code>
        <pre><code>{'{\n  "environment": "staging",\n  "timeoutMs": 3000\n}'}</code></pre>
      </>
    ),
  },
  {
    name: 'Nacos',
    title: '在项目旁打开配置中心',
    text: '为不同环境保存控制台地址和命名空间。切到独立页签，就能在 Nacos 控制台里核对配置和服务状态。',
    note: '控制台沿用 Nacos 自身的登录和权限设置。',
    caption: 'Nacos  /  staging',
    preview: (
      <dl>
        <div><dt>连接名称</dt><dd>预发布环境</dd></div>
        <div><dt>控制台地址</dt><dd>http://localhost:8848/nacos</dd></div>
        <div><dt>命名空间</dt><dd>staging</dd></div>
      </dl>
    ),
  },
]

export default function Toolbox() {
  const [index, setIndex] = useState(0)
  const tool = tools[index]

  return (
    <section className="container section toolbox" id="toolbox" aria-labelledby="toolbox-title">
      <div>
        <h2 id="toolbox-title">内置开发工具箱</h2>
        <div className="tool-choices" role="group" aria-label="切换开发工具">
          {tools.map((item, i) => (
            <button type="button" key={item.name} aria-pressed={index === i}
              aria-controls="tool-info tool-example" onClick={() => setIndex(i)}>{item.name}</button>
          ))}
        </div>
        <div id="tool-info" aria-live="polite">
          <h3>{tool.title}</h3>
          <p>{tool.text}</p>
          <small>{tool.note}{index > 0 && ' 连接从运行客户端的电脑发起。'}</small>
        </div>
      </div>
      <figure id="tool-example">
        <figcaption>{tool.caption}<span>示例</span></figcaption>
        <div className="sample">{tool.preview}</div>
      </figure>
    </section>
  )
}
