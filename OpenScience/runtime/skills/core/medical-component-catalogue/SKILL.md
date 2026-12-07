---
name: medical-component-catalogue
description: "Search a screened catalogue of 4,317 medical agent components (3,968 skills, 346 MCP tools) from 书生·青囊, each pinned to a repository commit. Use when the person asks whether a skill or tool exists for a task, wants one to add, or a method is needed that no loaded skill covers."
metadata:
  source: "uni-medical/Sage-Med-Harness at 55f66f2e (CC0-1.0), screened entries only"
---

# Medical component catalogue

书生·青囊 (Sage-Med-Harness, Shanghai AI Lab) catalogued about ten thousand open medical agent components and audited
each one: a risk verdict, quality scores and an install check. This skill carries only the entries that passed all
three — the verdict 暂未发现风险, a formal source, an eligible install check, every quality score at least 2 and a mean of
at least 3. Nothing it lists is installed here; it is a map of what exists, with the exact coordinates.

## Searching

Run the bundled script (no network; the path is relative to this skill's base directory):

```bash
python3 scripts/search_catalogue.py --query "competing risks" --limit 10
python3 scripts/search_catalogue.py --query 倾向性评分 --type skill
python3 scripts/search_catalogue.py --function 写作与报告 --query cover letter
python3 scripts/search_catalogue.py --show "<id from a result>"
python3 scripts/search_catalogue.py --stats
```

Words match names, descriptions (English), function labels (Chinese, such as 分析流程, 数据检索与查询, 写作与报告,
临床指南与医学术语) and tags; search in both languages when the first try returns little. Results come ranked by how many
words matched, then by quality.

## Answering with it

- Name what you found with its repository and what it does, from the result — never from memory — and say it is an
  entry of 书生·青囊's screened catalogue as of commit 55f66f2e, not something the platform has run or verified.
- A **skill** can be added by the person in 「插件与技能」 → import a skill from a public repository (公开仓库), with the
  three coordinates the result gives: the repository, the 40-character commit and the subdirectory. You cannot install it
  from the conversation. Before suggesting one, check the community packs this platform already ships
  (`medical-statistics-r`, `pharma-trial-methods`, `medsci-research-workflows`, `medical-writing-methods`) and the loaded
  skills: several catalogue entries are already here.
- An **MCP tool** or **DSH plugin** cannot be added by the person; it runs only after the platform adopts it. Name it as a
  lead, with its coordinates, and do the task with the tools you have.
- The catalogue is a snapshot: an upstream repository may have moved since. The runtime cannot browse GitHub, so do not
  claim more about an entry than its row says.
