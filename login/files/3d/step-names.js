// Reads the list of parts straight out of a STEP file. The 3D reader (occt-import-js)
// only keeps the first level of an assembly, so anything deeper would lose its name.
// A STEP file is a long list of numbered lines that point at each other, like
//   #12=PRODUCT('bracket',...);
// Gives back { name, children, meshes } where meshes are numbered in the reader's
// order, or null when the two don't clearly agree.
function stepTree(bytes, meshes) {
    if (bytes.length > 120e6) return null;
    const text = new TextDecoder('latin1').decode(bytes), kinds = new Map();
    const line = /#(\d+)\s*=\s*(PRODUCT|PRODUCT_DEFINITION(?:_FORMATION\w*|_SHAPE|_WITH_\w+)?|NEXT_ASSEMBLY_USAGE_OCCURRENCE|SHAPE_DEFINITION_REPRESENTATION|SHAPE_REPRESENTATION_RELATIONSHIP|\w*SHAPE_REPRESENTATION|MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|FACETED_BREP|SHELL_BASED_SURFACE_MODEL|CLOSED_SHELL|OPEN_SHELL)\s*\(((?:[^;']|'(?:[^']|'')*')*)\)\s*;/g;
    for (let m; (m = line.exec(text));) {
        const [, id, kind, rest] = m, words = [];
        const refs = rest.replace(/'((?:[^']|'')*)'/g, (_, w) => { words.push(w.replace(/''/g, "'")); return ''; }).match(/#\d+/g) || [];
        const key = kind.startsWith('PRODUCT_DEFINITION_FORMATION') ? 'version' : kind === 'PRODUCT_DEFINITION_SHAPE' ? 'has' : kind.startsWith('PRODUCT_DEFINITION') ? 'def' : /^(MANIFOLD_SOLID|BREP_WITH|FACETED_BREP|SHELL_BASED)/.test(kind) && !/REPRESENTATION/.test(kind) ? 'body' : /_SHELL$/.test(kind) ? 'shell' : kind === 'SHAPE_DEFINITION_REPRESENTATION' ? 'drawn' : kind === 'SHAPE_REPRESENTATION_RELATIONSHIP' ? 'same' : /SHAPE_REPRESENTATION$/.test(kind) ? 'rep' : kind === 'PRODUCT' ? 'product' : 'use';
        if (!kinds.has(key)) kinds.set(key, new Map());
        kinds.get(key).set(+id, { words, refs: refs.map((r) => +r.slice(1)) });
    }
    const all = (k) => kinds.get(k) || new Map();
    // Names with accents are written like \X2\00E9\X0\
    const plain = (s) => s.replace(/\\X2\\([0-9A-F]+)\\X0\\/gi, (_, h) => h.match(/.{4}/g).map((c) => String.fromCharCode(parseInt(c, 16))).join('')).replace(/\\X\\([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\\\/g, '\\').trim();
    const nameOf = (def) => { const v = all('version').get((all('def').get(def) || { refs: [] }).refs[0]), p = v && all('product').get(v.refs[0]); return p ? plain(p.words[1] || '') || plain(p.words[0] || '') : ''; };
    // How many faces each solid in a part has, to check against the 3D reader.
    const facesOf = (body) => all('body').get(body).refs.reduce((n, r) => n + (all('shell').get(r) || { refs: [] }).refs.length, 0);
    const linked = new Map();
    for (const { refs: [a, b] } of all('same').values()) for (const [x, y] of [[a, b], [b, a]]) linked.set(x, [...(linked.get(x) || []), y]);
    const solids = new Map();
    for (const { refs: [shape, rep] } of all('drawn').values()) {
        const has = all('has').get(shape), def = has && has.refs[0];
        if (!def || !all('def').has(def)) continue;
        const seen = new Set([rep]);
        for (const r of seen) for (const n of linked.get(r) || []) seen.add(n);
        const list = [...seen].flatMap((r) => (all('rep').get(r) || { refs: [] }).refs.filter((i) => all('body').has(i)));
        solids.set(def, [...(solids.get(def) || []), ...list]);
    }
    const inside = new Map(), used = new Set();
    for (const { refs: [parent, child] } of all('use').values()) { inside.set(parent, [...(inside.get(parent) || []), child]); used.add(child); }
    if (!used.size) return null;
    const tops = [...all('def').keys()].filter((d) => !used.has(d) && (inside.has(d) || solids.has(d)));
    const faces = [];
    const walk = (def, deep) => {
        if (deep > 40 || faces.length > meshes.length) return { name: '', children: [], meshes: [] };
        const mine = (solids.get(def) || []).map((b) => faces.push(facesOf(b)) - 1);
        return { name: nameOf(def), meshes: mine, children: (inside.get(def) || []).map((d) => walk(d, deep + 1)) };
    };
    const tree = { name: '', meshes: [], children: tops.map((d) => walk(d, 0)) };
    // Only trust it if every solid lines up with what the 3D reader found.
    return faces.length === meshes.length && faces.every((n, i) => n === meshes[i].brep_faces.length) ? tree : null;
}
if (typeof module !== 'undefined') module.exports = { stepTree };
