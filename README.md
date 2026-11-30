# 风机叶片分面标注的朝向编译与读图校验

fixtures/program.txt 保存源声明或示例规程。fixtures/records.json 保存与之对应的合成工位或业务记录。

## 交换约定

seam 的关系是渲染后共边方向应相反。翻片须变换片内边索引与已登记的裂纹参数。indexed 支持方向标记及已经定向的顶点片，ordered 只按物化顶点顺序读取。两者均接受重写后的边标记。

## 读取资料

fixtures/wire.json 含两次 TCP 连接的分片，十六进制内容拼接后为 UTF-8 的换行分隔 JSON。测试只用回环地址重新传送字节。channel 标明记录种类，session 是来源局部键，record 为原记录。分片边界没有消息含义。

使用 Node.js 24.22.2 和标准库。运行 node --test 核对输入及回环通信，运行 node input.mjs 查看输入摘要。读取入口也接受同结构资料目录。manifest.json 保存规程和记录原件的 SHA-256。
