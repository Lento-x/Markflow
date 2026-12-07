# MarkFlow 演示文档

一个 **所见即所得** 的 Markdown 阅读/编辑器，模仿 Typora，但 *不会* 因为文件变大而卡顿，也 **没有 2MB 打开上限**。

> 点击普通文本即可在原排版中直接编辑，移开光标提交修改。试试点击这一段。

## 行内样式

支持 **粗体**、*斜体*、***粗斜体***、~~删除线~~、==高亮==、`行内代码`，以及 [链接](https://example.com) 和自动链接 https://example.com 。

## 列表与任务

- 第一项
- 第二项
  - 嵌套项
  - 另一个嵌套项
- [ ] 待办事项（点击复选框可切换）
- [x] 已完成事项

1. 有序一
2. 有序二
3. 有序三

## 代码块

```js
// 点击代码块可编辑源码，移开即高亮渲染
const total = items.reduce((n, x) => n + x.value, 0);
function greet(name) { return `Hello, ${name}!`; }
```

```python
def fib(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a
```

## 表格

| 功能 | Typora | MarkFlow |
|:-----|:------:|---------:|
| 所见即所得 | ✓ | ✓ |
| 1MB 文件 | 卡顿 | 流畅 |
| 2MB+ 文件 | 禁止打开 | 正常打开 |

## 数学公式

$$
e^{i\pi} + 1 = 0
$$

行内公式 $E = mc^2$ 也支持。

## 引用与分隔

> 单层引用
> > 嵌套引用

---

## 图片

![占位图](https://via.placeholder.com/320x120.png "示例图片")

结束。试着打开一个 5MB 甚至 10MB 的文件看看流畅度。
