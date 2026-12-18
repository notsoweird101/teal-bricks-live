// Pure helpers for editing a Material Maker .ptex graph. Shared by the browser
// app (to put the current settings into the downloaded .ptex) and by the Node
// bridge (to hand Material Maker exactly what the browser shows).

/** Find a node by its path ("graph/Bricks"), descending into sub-graphs. */
export function findNode(ptex, nodePath) {
  let graph = ptex;
  let node = null;
  for (const part of nodePath.split('/')) {
    node = (graph.nodes ?? []).find((n) => n.name === part) ?? null;
    if (!node) return null;
    graph = node;
  }
  return node;
}

export function setNodeParam(ptex, nodePath, param, value) {
  const node = findNode(ptex, nodePath);
  if (!node) throw new Error(`ptex node "${nodePath}" not found`);
  node.parameters ??= {};
  node.parameters[param] = value;
}

/** Select one of the sample's pattern configurations (graph/gen_parameters). */
export function applyVariant(ptex, spec, index) {
  const v = spec.variants;
  const graphNode = findNode(ptex, v.node);
  if (!graphNode) throw new Error(`variant node ${v.node} not found`);
  graphNode.parameters ??= {};
  graphNode.parameters[v.param] = index;
  const config = findNode(ptex, v.configNode);
  const widget = config?.widgets?.find((w) => w.name === v.param);
  if (!widget) throw new Error('pattern configuration widget not found');
  config.parameters ??= {};
  config.parameters[v.param] = index;
  const entries = Object.values(widget.configurations)[index];
  if (!entries) throw new Error(`pattern configuration ${index} not found`);
  const parent = v.configNode.split('/').slice(0, -1).join('/');
  for (const e of entries) setNodeParam(ptex, parent ? `${parent}/${e.node}` : e.node, e.widget, e.value);
  return ptex;
}

const asArray = (p) => (Array.isArray(p) ? p : [p]);

/**
 * Write the app's control values into a ptex so Material Maker renders exactly
 * what the browser shows. Controls missing from `values` are left alone.
 */
export function applyValues(ptex, manifest, values) {
  for (const c of manifest.controls) {
    if (!(c.id in values)) continue;
    const v = values[c.id];
    switch (c.kind) {
      case 'float': {
        // Values driven by a remote/graph parameter (c.ptex) must be written
        // there, otherwise Material Maker re-applies the remote value on load.
        // The node itself is updated too when it is stored inline in the ptex.
        if (c.ptex) for (const p of asArray(c.ptex.param)) setNodeParam(ptex, c.ptex.node, p, v);
        if (!c.ptex || findNode(ptex, c.node)) for (const p of asArray(c.param)) setNodeParam(ptex, c.node, p, v);
        break;
      }
      case 'gradientColours': {
        const pts = findNode(ptex, c.node).parameters[c.param].points;
        v.forEach((rgb, i) => {
          if (pts[i]) Object.assign(pts[i], { r: rgb[0], g: rgb[1], b: rgb[2] });
        });
        break;
      }
      case 'gradientGrey': {
        const p = findNode(ptex, c.node).parameters[c.param].points[c.index];
        Object.assign(p, { r: v, g: v, b: v });
        break;
      }
      case 'colourGrey': {
        Object.assign(findNode(ptex, c.node).parameters[c.param], { r: v, g: v, b: v });
        break;
      }
      case 'seed': {
        // Material Maker adds the parent graphs' seeds to a node's own seed.
        findNode(ptex, c.node).seed = v - c.seedOffset;
        break;
      }
      default:
        break;
    }
  }
  return ptex;
}

/**
 * Material Maker re-applies the selected configuration of a config_control
 * (the sample's Pattern menu) when it loads a graph, which would undo edits to
 * rows, columns, repeat, stone count... Copy the current node values into the
 * selected configuration so the file loads exactly as edited.
 */
export function syncConfiguration(ptex, spec) {
  const v = spec.variants;
  const config = findNode(ptex, v.configNode);
  const widget = config?.widgets?.find((w) => w.name === v.param);
  if (!widget) return ptex;
  const index = Number(findNode(ptex, v.node)?.parameters?.[v.param] ?? config.parameters?.[v.param] ?? 0);
  const entries = Object.values(widget.configurations)[index];
  const parent = v.configNode.split('/').slice(0, -1).join('/');
  for (const e of entries ?? []) {
    const node = findNode(ptex, parent ? `${parent}/${e.node}` : e.node);
    const value = node?.parameters?.[e.widget];
    if (typeof value === 'number') e.value = value;
  }
  return ptex;
}

/** Pattern + control values + configuration sync: the graph Material Maker should render. */
export function applySettings(ptex, spec, manifest, values, { applyPattern = true } = {}) {
  if (applyPattern) applyVariant(ptex, spec, manifest.variant.index);
  applyValues(ptex, manifest, values);
  return syncConfiguration(ptex, spec);
}

/** Set the Material node's export resolution (stored as log2 of the pixels). */
export function setExportSize(ptex, pixels) {
  const mat = (ptex.nodes ?? []).find((n) => n.type === 'material');
  if (!mat) throw new Error('no material node');
  mat.parameters.size = Math.round(Math.log2(pixels));
  return ptex;
}
