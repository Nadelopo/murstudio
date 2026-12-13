import { elementIssue, forbiddenAttribute, numberList, readProjection } from './vector'
import {
  maxAttributes, maxAttributeLength, maxDepth, maxDimension, maxNodes, maxSvgBytes, minDimension,
  SvgImportError, type SvgImportCode,
} from '../svg-face/importErrors'

const svgNamespace = 'http://www.w3.org/2000/svg'

function size(value: string) {
  if (value.length > 64) {
    throw new SvgImportError('viewport')
  }
  const values = numberList(value.trim().replace(/px$/, ''))
  if (values.length !== 1 || values[0] <= 0) {
    throw new SvgImportError('viewport')
  }
  return values[0]
}

function viewport(root: Element) {
  const box = root.getAttribute('viewBox')
  const width = root.getAttribute('width')
  const height = root.getAttribute('height')
  if (box !== null) {
    if (box.length > maxAttributeLength) {
      throw new SvgImportError('viewport')
    }
    for (const dimension of [width, height]) {
      if (dimension !== null && dimension !== '100%') {
        size(dimension)
      }
    }

    const values = numberList(box)
    if (values.length !== 4) {
      throw new SvgImportError('viewport')
    }
    return values
  }
  if (!width || !height) {
    throw new SvgImportError('viewport')
  }
  return [0, 0, size(width), size(height)]
}

function dimensions(root: Element, problems: Set<SvgImportCode>) {
  try {
    const [x, y, width, height] = viewport(root)
    if (width < minDimension || width > maxDimension || height < minDimension || height > maxDimension) {
      problems.add('viewport')
    }
    return { x, y, width, height }
  } catch (reason) {
    if (!(reason instanceof SvgImportError)) {
      throw reason
    }
    problems.add('viewport')
  }
}

function attributes(node: Element, problems: Set<SvgImportCode>, root = false) {
  if (node.prefix || (node.namespaceURI !== null && node.namespaceURI !== svgNamespace)) {
    problems.add('namespace')
  }
  if (node.attributes.length > maxAttributes) {
    throw new SvgImportError(problems.add('attributes'))
  }

  const attrs: Record<string, string> = Object.create(null)
  for (const { name, value, namespaceURI } of node.attributes) {
    if (root && name === 'xmlns' && value === svgNamespace) continue
    if (namespaceURI) {
      problems.add('namespace')
    }
    if (root) {
      if (['viewBox', 'width', 'height'].includes(name)) continue
      if (name === 'version' && ['1.0', '1.1', '2.0'].includes(value)) continue
    }
    if (node.tagName === 'g' && name === 'id') continue
    const forbidden = forbiddenAttribute(name)
    if (forbidden) {
      problems.add(forbidden)
    } else if (!namespaceURI) {
      attrs[name] = value
    }
  }
  return attrs
}

// XML существует только в отдельном документе. Никакие DOM-узлы загрузки
// не переходят в сцену. Проекция проверяется тем же кодом, что данные на диске.
function extract(root: Element) {
  const problems = new Set<SvgImportCode>()
  const common = attributes(root, problems, true)
  const box = dimensions(root, problems)
  let count = 0

  function collect(parent: Element, depth: number, supported: boolean): unknown[] {
    const children = []
    for (const item of parent.childNodes) {
      if (item.nodeType === Node.COMMENT_NODE ||
          (item.nodeType === Node.TEXT_NODE && !item.textContent?.trim())) continue

      if (item.nodeType !== Node.ELEMENT_NODE) {
        // Например, содержимое script уже учтено как скрипт, а не как текст рисунка.
        if (supported) {
          problems.add(item.nodeType === Node.TEXT_NODE ? 'text' : 'structure')
        }
        continue
      }
      if (++count > maxNodes || depth > maxDepth) {
        throw new SvgImportError(problems.add(count > maxNodes ? 'nodes' : 'depth'))
      }
      if (supported && parent !== root && parent.tagName !== 'g') {
        problems.add('structure')
      }

      const element = item as Element
      const tag = element.tagName
      const problem = elementIssue(tag)
      if (problem) {
        problems.add(problem)
      }
      const attrs = attributes(element, problems)
      const nested = collect(element, depth + 1, supported && !problem)
      if (!supported || problem) continue

      const name = element.getAttribute('id')
      children.push(tag === 'g'
        ? { tag, attrs, children: nested, ...(name === null ? {} : { name }) }
        : { tag, attrs })
    }
    return children
  }

  const content = collect(root, 1, true)
  const children = Object.keys(common).length ? [{ tag: 'g', attrs: common, children: content }] : content
  // Даже если от части документа нельзя построить проекцию, проверяем
  // оставшиеся контуры. При любом отказе readProjection не вернёт дерево.
  return readProjection({ kind: 'svg', ...box, children }, problems)
}

export async function loadSvg(file: File) {
  if (file.size > maxSvgBytes) {
    throw new SvgImportError('size', file.size)
  }

  let bytes: ArrayBuffer
  try {
    bytes = await file.arrayBuffer()
  } catch {
    // Ошибка доступа к локальному файлу не даёт оснований исправлять рисунок.
    throw new Error('Не удалось открыть файл на устройстве. Повторите выбор файла.')
  }
  if (bytes.byteLength > maxSvgBytes) {
    throw new SvgImportError('size', bytes.byteLength)
  }
  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new SvgImportError('encoding')
  }
  // Отсекаем DTD, объявления сущностей и обработку таблиц стилей до XML-парсера.
  const declaration = /^<\?xml\s+[^?]*\?>/.exec(source)?.[0] ?? ''
  const encoding = /\bencoding\s*=\s*['"]([^'"]+)['"]/.exec(declaration)?.[1]
  if (encoding && !/^utf-?8$/i.test(encoding)) {
    throw new SvgImportError('encoding')
  }
  const marker = /<!--|<\?|<!DOCTYPE|<!ENTITY/gi
  marker.lastIndex = declaration.length
  let match
  while ((match = marker.exec(source))) {
    if (match[0] !== '<!--') {
      throw new SvgImportError('directive')
    }

    // Внутри XML-комментария запрещена вторая пара дефисов до закрытия.
    const end = source.indexOf('--', marker.lastIndex)
    if (end === -1 || source[end + 2] !== '>') {
      throw new SvgImportError('xml')
    }
    marker.lastIndex = end + 3
  }
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml')
  const root = doc.documentElement
  if (doc.doctype || doc.getElementsByTagNameNS('*', 'parsererror').length) {
    throw new SvgImportError('xml')
  }
  if (root.tagName !== 'svg') {
    throw new SvgImportError('root')
  }
  return extract(root)
}
