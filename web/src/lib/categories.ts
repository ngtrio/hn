export interface CategoryMeta {
  id: CategoryId
  label: string
  shortLabel: string
  description: string
}

export const CATEGORY_IDS = [
  'ai',
  'programming',
  'systems',
  'opensource',
  'web',
  'data',
  'security',
  'hardware',
  'business',
  'science',
  'culture',
  'other',
] as const

export type CategoryId = (typeof CATEGORY_IDS)[number]

export const CATEGORIES: readonly CategoryMeta[] = [
  { id: 'ai', label: 'AI 与大模型', shortLabel: 'AI', description: 'LLM、Agent、机器学习、AI 基础设施与应用' },
  { id: 'programming', label: '编程语言与工程', shortLabel: '编程', description: '语言特性、编译器、软件工程、开发工具、测试' },
  { id: 'systems', label: '系统与底层', shortLabel: '系统', description: 'OS、网络、分布式系统、性能调优、内核、云原生' },
  { id: 'opensource', label: '开源与项目', shortLabel: '开源', description: '新开源项目、Show HN 工具、开源协议与社区' },
  { id: 'web', label: 'Web 与前端', shortLabel: 'Web', description: '浏览器、CSS/JS/TS、框架、图形与交互' },
  { id: 'data', label: '数据库与存储', shortLabel: '数据库', description: 'SQLite/Postgres、搜索引擎、数据工程、存储引擎' },
  { id: 'security', label: '安全与隐私', shortLabel: '安全', description: '漏洞分析、密码学、隐私保护、逆向工程' },
  { id: 'hardware', label: '硬件与芯片', shortLabel: '硬件', description: 'CPU/GPU、嵌入式、机器人、DIY 硬件' },
  { id: 'business', label: '商业与创业', shortLabel: '商业', description: '创业故事、融资、定价策略、科技巨头动向、职场' },
  { id: 'science', label: '科学与前沿', shortLabel: '科学', description: '物理、生物、航天、数学、论文科普' },
  { id: 'culture', label: '社会与观点', shortLabel: '观点', description: '科技伦理、互联网文化、政策法规、个人随笔' },
  { id: 'other', label: '其他', shortLabel: '其他', description: '不属于上述领域的有趣内容' },
] as const

export const CATEGORY_MAP: Record<CategoryId, CategoryMeta> = Object.fromEntries(
  CATEGORIES.map((c) => [c.id, c]),
) as Record<CategoryId, CategoryMeta>

export function isCategoryId(value: string): value is CategoryId {
  return (CATEGORY_IDS as readonly string[]).includes(value)
}

export function getCategoryShortLabel(category: string): string {
  return isCategoryId(category) ? CATEGORY_MAP[category].shortLabel : '其他'
}

export function getCategoryLabel(category: string): string {
  return isCategoryId(category) ? CATEGORY_MAP[category].label : '其他'
}

export const STANCE_LABELS = {
  insight: '洞察',
  support: '认同',
  skeptical: '反方',
  related: '延伸',
} as const

export type Stance = keyof typeof STANCE_LABELS
