// Leaves are native terminal content IDs, never tab positions or SSH commands.
export const directions = ['left', 'right', 'top', 'bottom']
export const leaves = node => !node ? [] : typeof node === 'string' ? [node] : [...leaves(node.a), ...leaves(node.b)]
const pair = (axis, a, b) => ({ axis, ratio: .5, a, b })

export function prune(node, keep) {
  if (typeof node === 'string') return keep.has(node) ? node : null
  const a = prune(node.a, keep), b = prune(node.b, keep)
  return a && b ? { ...node, a, b } : a || b
}

function map(node, fn) {
  return typeof node === 'string' ? fn(node) : { ...node, a: map(node.a, fn), b: map(node.b, fn) }
}

export function split(node, target, added, edge) {
  const ids = leaves(node)
  if (!directions.includes(edge) || !ids.includes(target) || ids.includes(added) || ids.length >= 4)
    throw Error('无法继续分栏，最多同时显示四个终端')
  const axis = edge === 'left' || edge === 'right' ? 'x' : 'y'
  const first = edge === 'left' || edge === 'top'
  return map(node, id => id !== target ? id : first ? pair(axis, added, id) : pair(axis, id, added))
}

export function move(node, from, to, edge) {
  const ids = leaves(node)
  if (from === to || !ids.includes(from) || !ids.includes(to)) return node
  if (edge === 'center') return map(node, id => id === from ? to : id === to ? from : id)
  return split(prune(node, new Set(ids.filter(id => id !== from))), to, from, edge)
}

export function balance(node) {
  const [a, b, c, d] = leaves(node)
  if (d) return pair('y', pair('x', a, b), pair('x', c, d))
  if (c) return pair('x', a, pair('y', b, c))
  return pair(node.axis, a, b)
}

export function zone(x, y) {
  const distances = [x, 1 - x, y, 1 - y]
  const closest = Math.min(...distances)
  return closest < .28 ? directions[distances.indexOf(closest)] : 'center'
}

function minimum(node, axis) {
  if (typeof node === 'string') return axis === 'x' ? 160 : 105
  const a = minimum(node.a, axis), b = minimum(node.b, axis)
  return node.axis === axis ? a + b : Math.max(a, b)
}

// Keep the user's preferred ratios even when opening AI chat reduces the available width.
export function layout(node, width, height) {
  const panes = [], dividers = []
  function walk(n, x, y, w, h) {
    if (typeof n === 'string') return panes.push({ id: n, x, y, w, h })
    const horizontal = n.axis === 'x', size = horizontal ? w : h
    const a = minimum(n.a, n.axis), b = minimum(n.b, n.axis)
    const scale = Math.min(1, size / (a + b))
    const cut = Math.round(Math.max(a * scale, Math.min(size - b * scale, size * n.ratio)))
    dividers.push({ node: n, x, y, w, h, cut })
    if (horizontal) {
      walk(n.a, x, y, cut, h)
      walk(n.b, x + cut, y, w - cut, h)
    } else {
      walk(n.a, x, y, w, cut)
      walk(n.b, x, y + cut, w, h - cut)
    }
  }
  walk(node, 0, 0, width, height)
  return { panes, dividers }
}
