import { parseAttributes, type Attributes } from './inline'
import type { DivBlock } from './syntax'

function positiveInteger(value: string | undefined) {
  const number = Number(value)
  return Number.isSafeInteger(number) && number > 0 ? number : undefined
}

function isWidthList(value: unknown): value is number[] {
  return Array.isArray(value) && value.length > 0 && value.every(w => typeof w === 'number' && Number.isFinite(w) && w !== 0)
}

export function tableWidths(table: HTMLTableElement, value: unknown) {
  const widths: unknown = typeof value === 'string' ? value.replace(/^\[|\]$/g, '').split(',').map(Number) : value
  if (!isWidthList(widths) || widths.some(w => w < 0)) return
  table.querySelector(':scope > colgroup.qmd-colwidths')?.remove()
  const group = table.ownerDocument.createElement('colgroup')
  group.className = 'qmd-colwidths'
  const total = widths.reduce((a, b) => a + b, 0)
  for (const width of widths) group.createEl('col').style.width = (100 * width / total) + '%'
  table.tHead?.before(group)
  if (!group.parentElement) table.insertBefore(group, table.tBodies[0] ?? null)
  table.classList.add('qmd-table-widths')
}

function listTable(content: HTMLElement, block: DivBlock) {
  const list = content.querySelector<HTMLElement>(':scope > ul')
  if (!list) return
  const rows = Array.from(list.children, item => item.querySelector<HTMLElement>(':scope > ul'))
  if (!rows.length || rows.some(row => !row?.children.length)) return
  const { values } = block.attributes
  const table = content.ownerDocument.createElement('table')
  const headerRows = values['header-rows'] === '0' ? 0 : positiveInteger(values['header-rows']) ?? 1
  const headerCols = positiveInteger(values['header-cols']) ?? 0
  const head = headerRows ? table.createTHead() : undefined
  const body = table.createTBody()
  const aligns = (values.aligns ?? '').split(',').map(s => s.trim())
  const alignment: Record<string, string> = { l: 'left', c: 'center', r: 'right' }
  const occupied: number[] = []
  rows.forEach((cells, index) => {
    const row = (index < headerRows ? head! : body).insertRow()
    let column = 0
    for (const item of Array.from(cells!.children)) {
      while (occupied[column] > index) column++
      const heading = index < headerRows || column < headerCols
      const cell = row.createEl(heading ? 'th' : 'td')
      if (heading) cell.scope = index < headerRows ? 'col' : 'row'
      item.querySelectorAll(':scope > .list-bullet, :scope > .list-collapse-indicator').forEach(el => el.remove())
      const paragraph = item.firstElementChild?.tagName === 'P' ? item.firstElementChild : item
      const marker = paragraph.firstElementChild as HTMLElement | null
      const attrs = marker?.dataset.qmdCellAttrs ? parseAttributes(marker.dataset.qmdCellAttrs) : null
      if (attrs) {
        cell.colSpan = positiveInteger(attrs.values.colspan) ?? 1
        cell.rowSpan = positiveInteger(attrs.values.rowspan) ?? 1
        if (marker!.className) cell.className = marker!.className
        if (attrs.id) cell.dataset.qmdId = attrs.id
        marker!.remove()
      }
      const align = attrs?.values.align ?? aligns[column]
      if (Object.hasOwn(alignment, align)) cell.style.textAlign = alignment[align]
      for (let i = 0; i < cell.colSpan; i++) occupied[column + i] = index + cell.rowSpan
      column += cell.colSpan
      if (item.matches('li.task-list-item')) cell.createEl('ul', { cls: 'contains-task-list' }).append(item)
      else cell.append(...item.childNodes)
    }
  })
  if (block.caption) {
    const paragraph = list.previousElementSibling
    if (paragraph?.tagName === 'P') {
      table.createCaption().append(...paragraph.childNodes)
      paragraph.remove()
    }
  }
  list.replaceWith(table)
  return table
}

function layoutRows(attrs: Attributes, count: number): number[][] {
  const values = attrs.values
  const rows = positiveInteger(values['layout-nrow'])
  const columns = positiveInteger(values['layout-ncol']) ?? (rows && Math.ceil(count / rows))
  if (columns) return [Array.from({ length: Math.min(columns, count) }, () => 1)]
  if (!values.layout) return []
  try {
    const layout: unknown = JSON.parse(values.layout)
    if (!Array.isArray(layout) || !layout.length) return []
    const rows: unknown[] = Array.isArray(layout[0]) ? layout : [layout]
    return rows.every((row): row is number[] => isWidthList(row) && row.some(w => w > 0)) ? rows : []
  } catch {
    return []
  }
}

export function layoutBlock(content: HTMLElement, block: DivBlock, defaults: Record<string, unknown>) {
  const { values, id } = block.attributes
  if (block.kind === 'list-table') {
    const table = listTable(content, block)
    if (table) {
      tableWidths(table, values['tbl-colwidths'] ?? values.widths ?? defaults['tbl-colwidths'])
      if ((values['tbl-cap-location'] ?? defaults['tbl-cap-location']) === 'bottom') table.caption?.classList.add('qmd-caption-bottom')
    }
    return
  }
  const table = content.querySelector<HTMLTableElement>(':scope > table, :scope > .table-wrapper > table')
  if (table && values['tbl-colwidths']) tableWidths(table, values['tbl-colwidths'])
  const caption = block.caption && content.lastElementChild?.tagName === 'P' ? content.lastElementChild : null
  if (caption) caption.classList.add('qmd-float-caption')
  const cells = Array.from(content.children).filter((el): el is HTMLElement => el.instanceOf(HTMLElement) && el !== caption)
  const rows = layoutRows(block.attributes, cells.length)
  if (cells.length && rows.length) {
    let index = 0, number = 0
    while (index < cells.length) {
      const widths = rows[Math.min(number++, rows.length - 1)]
      const row = content.createDiv({ cls: 'qmd-layout-row' })
      row.style.gridTemplateColumns = widths.map(w => 'minmax(0,' + Math.abs(w) + 'fr)').join(' ')
      const align = values['layout-valign']
      row.style.alignItems = align === 'bottom' ? 'end' : align === 'center' ? 'center' : 'start'
      widths.forEach((width, column) => {
        if (width < 0 || index === cells.length) return
        const cell = cells[index++]
        cell.style.gridColumn = String(column + 1)
        row.append(cell)
      })
    }
  }
  if (caption) {
    const key = id.startsWith('tbl-') ? 'tbl-cap-location' : 'fig-cap-location'
    if ((values[key] ?? values['cap-location'] ?? defaults[key] ?? defaults['cap-location'] ?? (key === 'tbl-cap-location' ? 'top' : 'bottom')) === 'top') content.prepend(caption)
    else content.append(caption)
  }
}
