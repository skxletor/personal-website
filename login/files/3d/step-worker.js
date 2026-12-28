// Reads STEP and IGES files in the background, using Open CASCADE (occt-import-js,
// LGPL 2.1, see occt-license.txt).
importScripts('occt-import-js.js', 'step-names.js');
onmessage = async ({ data }) => {
    try {
        const occt = await occtimportjs({ locateFile: (name) => name });
        const how = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.001, angularDeflection: 0.4 };
        const r = data.kind === 'iges' ? occt.ReadIgesFile(data.bytes, how) : occt.ReadStepFile(data.bytes, how);
        if (!r.success || !r.meshes.length) return postMessage({ error: 'There is no 3D shape in this file.' });
        let tree = null;
        if (data.kind !== 'iges') try { tree = stepTree(data.bytes, r.meshes); } catch { /* the reader's own list still works */ }
        const move = [], meshes = r.meshes.map((m) => {
            const position = new Float32Array(m.attributes.position.array), normal = m.attributes.normal && new Float32Array(m.attributes.normal.array), index = new Uint32Array(m.index.array);
            move.push(position.buffer, index.buffer, ...(normal ? [normal.buffer] : []));
            return { name: m.name, position, normal, index, color: m.color, faces: (m.brep_faces || []).map((f) => ({ first: f.first, last: f.last, color: f.color })) };
        });
        postMessage({ meshes, tree: tree || r.root }, move);      // the tree says which parts are in which sub-assembly
    } catch (e) {
        postMessage({ error: /memory/i.test(String(e)) ? 'This model is too big for your browser.' : 'This file could not be read.' });
    }
};
