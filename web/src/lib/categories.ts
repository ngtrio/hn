export const CATEGORIES = [
  { id: 'ai', label: 'AI 与大模型', shortLabel: 'AI' },
  { id: 'programming', label: '编程语言与工程', shortLabel: '编程' },
  { id: 'systems', label: '系统与底层', shortLabel: '系统' },
  { id: 'opensource', label: '开源与项目', shortLabel: '开源' },
  { id: 'web', label: 'Web 与前端', shortLabel: 'Web' },
  { id: 'data', label: '数据库与存储', shortLabel: '数据库' },
  { id: 'security', label: '安全与隐私', shortLabel: '安全' },
  { id: 'hardware', label: '硬件与芯片', shortLabel: '硬件' },
  { id: 'business', label: '商业与创业', shortLabel: '商业' },
  { id: 'science', label: '科学与前沿', shortLabel: '科学' },
  { id: 'culture', label: '社会与观点', shortLabel: '观点' },
  { id: 'other', label: '其他', shortLabel: '其他' },
] as const

export type CategoryId = (typeof CATEGORIES)[number]['id']

const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.id, c])) as Record<
  CategoryId,
  (typeof CATEGORIES)[number]
>

export const isCategoryId = (v: string): v is CategoryId => v in CATEGORY_MAP
export const getCategoryShortLabel = (c: string) => (isCategoryId(c) ? CATEGORY_MAP[c].shortLabel : '其他')
export const getCategoryLabel = (c: string) => (isCategoryId(c) ? CATEGORY_MAP[c].label : '其他')

export const STANCE_LABELS = {
  insight: '洞察',
  skeptical: '反方',
  debate: '交锋',
  support: '认同',
  related: '延伸',
} as const
export type Stance = keyof typeof STANCE_LABELS
