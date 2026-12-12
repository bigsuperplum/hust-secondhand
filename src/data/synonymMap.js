'use strict'

/**
 * 同义词 / 校园缩写词典。
 *
 * 每个词组：key 是学生最常用的输入（缩写或俗称），terms 是这个词组覆盖的全部说法。
 * searchUtil.expandTerms() 用它把输入展开成同义词组，例如：
 *     expandTerms('dw').terms → dw / 大物 / 大学物理 / 大物实验
 *
 * 维护约定：key 必须是 terms 里某个词的拼音首字母缩写或英文简称，新增词组时跑一遍
 * `node tests/run-tests.js` 里的词典自检。
 */
const SYNONYM_GROUPS = [
  // ---- 公共基础课 ----
  { key: 'dw', terms: ['大物', '大学物理', '大物实验'] },
  { key: 'gs', terms: ['高数', '高等数学', '微积分'] },
  { key: 'xd', terms: ['线代', '线性代数'] },
  { key: 'gl', terms: ['概统', '概率论', '概率论与数理统计'] },
  { key: 'dy', terms: ['大英', '大学英语', '新视野大学英语'] },
  { key: 'sx', terms: ['数学', '高等数学', '线性代数', '概率论与数理统计'] },
  // ---- 计算机类 ----
  { key: 'cyy', terms: ['c语言', 'c程序设计', '程序设计基础'] },
  { key: 'sjjg', terms: ['数据结构'] },
  { key: 'jw', terms: ['计网', '计算机网络'] },
  { key: 'czxt', terms: ['操作系统', '计算机操作系统'] },
  { key: 'zcyl', terms: ['组原', '计算机组成原理'] },
  { key: 'sjk', terms: ['数据库', '数据库系统概论'] },
  { key: 'byyl', terms: ['编译原理', '编译器'] },
  { key: 'csapp', terms: ['csapp', '深入理解计算机系统'] },
  { key: 'sfjd', terms: ['算法导论', 'clrs'] },
  { key: 'jqxx', terms: ['机器学习', '西瓜书'] },
  { key: 'tjxx', terms: ['统计学习方法'] },
  // ---- 电类 / 机械类 ----
  { key: 'dl', terms: ['电路', '电路原理'] },
  { key: 'md', terms: ['模电', '模拟电子技术基础'] },
  { key: 'sd', terms: ['数电', '数字电子技术基础'] },
  { key: 'zk', terms: ['自控', '自动控制原理'] },
  { key: 'xh', terms: ['信号', '信号与系统'] },
  { key: 'jxsj', terms: ['机械设计'] },
  { key: 'jxyl', terms: ['机械原理'] },
  { key: 'll', terms: ['理力', '理论力学'] },
  // ---- 数码 / 日用 / 代步 ----
  { key: 'phone', terms: ['手机', '二手手机'] },
  { key: 'laptop', terms: ['笔记本', '笔记本电脑'] },
  { key: 'keyboard', terms: ['键盘', '机械键盘'] },
  { key: 'earbuds', terms: ['耳机', '蓝牙耳机'] },
  { key: 'monitor', terms: ['显示器', '电脑显示器'] },
  { key: 'lamp', terms: ['台灯', '护眼灯'] },
  { key: 'kettle', terms: ['热水壶', '电水壶'] },
  { key: 'fan', terms: ['小风扇', '电风扇'] },
  { key: 'bike', terms: ['自行车', '单车'] },
  { key: 'scooter', terms: ['电动车', '电瓶车', '小电驴'] },
  { key: 'skateboard', terms: ['滑板', '长板'] },
  { key: 'calc', terms: ['计算器', '卡西欧'] }
]

/** 词 → 所属词组（一个词可以属于多个词组，例如「高等数学」既在 gs 也在 sx）。 */
const TERM_TO_GROUPS = (function buildReverseIndex() {
  const index = {}
  SYNONYM_GROUPS.forEach(function (group) {
    group.terms.forEach(function (term) {
      if (!index[term]) index[term] = []
      if (index[term].indexOf(group) === -1) index[term].push(group)
    })
  })
  return index
})()

/**
 * 找出输入词命中的词组：
 *   1. 输入等于某个词组的 key（dw、gs、csapp…）；
 *   2. 输入等于词组里的某个词（大物、大物实验…）；
 *   3. 输入里包含某个长度 ≥ 2 的词（"大物实验指导书" 命中 "大物"）。
 * 返回的词组按命中强度排序（key 精确 > 词精确 > 包含），最多 3 组，避免同义词过度扩散。
 */
function matchGroups(normalizedInput) {
  if (!normalizedInput) return []
  const scored = []
  SYNONYM_GROUPS.forEach(function (group) {
    let strength = 0
    if (group.key === normalizedInput) {
      strength = 3
    } else if (group.terms.indexOf(normalizedInput) !== -1) {
      strength = 2
    } else {
      for (let i = 0; i < group.terms.length; i++) {
        const term = group.terms[i]
        if (term.length >= 2 && normalizedInput.indexOf(term) !== -1) {
          strength = 1
          break
        }
      }
    }
    if (strength > 0) scored.push({ group: group, strength: strength })
  })
  scored.sort(function (a, b) { return b.strength - a.strength })
  return scored.slice(0, 3).map(function (entry) { return entry.group })
}

/** 把输入展开成同义词列表（不含输入本身）。 */
function expandSynonyms(normalizedInput) {
  const out = []
  matchGroups(normalizedInput).forEach(function (group) {
    group.terms.forEach(function (term) {
      if (term !== normalizedInput && out.indexOf(term) === -1) out.push(term)
    })
  })
  return out
}

module.exports = {
  SYNONYM_GROUPS: SYNONYM_GROUPS,
  TERM_TO_GROUPS: TERM_TO_GROUPS,
  matchGroups: matchGroups,
  expandSynonyms: expandSynonyms
}
