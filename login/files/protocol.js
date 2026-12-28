// The secret handshake and scrambling shared by the hub app and the website.
// The SAME file lives in both places (hub-app/lib and personal-website/login/files).
//
// Files password --(slow math)--> master key --(fresh random numbers)--> keys
// that work for one visit only. The server in the middle never sees any of them.
(function (root, make) {
    if (typeof module === 'object' && module.exports) module.exports = make();
    else root.HubProtocol = make();
})(typeof self !== 'undefined' ? self : this, function () {
    const subtle = globalThis.crypto.subtle;
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const MIN_ITERATIONS = 600000;
    const KIND = { HELLO: 1, CHALLENGE: 2, PROOF: 3, WELCOME: 4, REFUSED: 5, SEALED: 16 };

    const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
    const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
    const unb64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

    function join(...parts) {
        const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
        let at = 0;
        for (const p of parts) { out.set(p, at); at += p.length; }
        return out;
    }

    // Turns the password into a key. Slow on purpose, so guessing is slow too.
    async function deriveMaster(password, salt, iterations) {
        if (!(iterations >= MIN_ITERATIONS && iterations <= 5000000) || salt.length < 16) {
            throw new Error('Unsafe password settings');
        }
        const base = await subtle.importKey('raw', enc.encode(password.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
        return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, base, 256));
    }

    // A form of the key that the browser can use but never show, even to this page.
    const keepable = (master) => subtle.importKey('raw', master, 'HKDF', false, ['deriveBits']);

    // One-visit keys: one for each direction, plus one to prove the password.
    async function sessionKeys(master, siteRandom, hubRandom) {
        const base = master instanceof CryptoKey ? master : await keepable(master);
        const bits = new Uint8Array(await subtle.deriveBits(
            { name: 'HKDF', hash: 'SHA-256', salt: join(siteRandom, hubRandom), info: enc.encode('hub v1 session') }, base, 768));
        const aes = (b) => subtle.importKey('raw', b, 'AES-GCM', false, ['encrypt', 'decrypt']);
        return {
            toHub: await aes(bits.slice(0, 32)),
            toSite: await aes(bits.slice(32, 64)),
            proof: await subtle.importKey('raw', bits.slice(64, 96), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']),
        };
    }
    const prove = async (keys, who) => new Uint8Array(await subtle.sign('HMAC', keys.proof, enc.encode(who)));
    const checkProof = (keys, who, proof) => subtle.verify('HMAC', keys.proof, proof, enc.encode(who));

    // One direction of a scrambled conversation. Messages are numbered, so a
    // copied, reordered or missing message is rejected.
    function sealer(key) {
        let n = 0;
        return async (header, body) => {
            const count = counter(n++);
            const h = enc.encode(JSON.stringify(header));
            const size = new Uint8Array(4);
            new DataView(size.buffer).setUint32(0, h.length);
            const plain = join(size, h, body || new Uint8Array(0));
            const box = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: iv(count) }, key, plain));
            return join(Uint8Array.of(KIND.SEALED), count, box);
        };
    }
    function opener(key) {
        let n = 0;
        return async (message) => {
            const count = message.slice(1, 9);
            const want = counter(n++);
            if (message[0] !== KIND.SEALED || !want.every((b, i) => b === count[i])) throw new Error('Message out of order');
            const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: iv(count) }, key, message.slice(9)));
            const size = new DataView(plain.buffer).getUint32(0);
            return { header: JSON.parse(dec.decode(plain.subarray(4, 4 + size))), body: plain.subarray(4 + size) };
        };
    }
    function counter(n) {
        const c = new Uint8Array(8);
        new DataView(c.buffer).setBigUint64(0, BigInt(n));
        return c;
    }
    const iv = (count) => join(new Uint8Array(4), count);

    // ---- Copies kept in Backblaze ----
    // Scrambled with their own key. The label is checked too, so a copy can't
    // be swapped with a different one without being noticed.
    async function storageKey(master) {
        const base = master instanceof CryptoKey ? master : await keepable(master);
        const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: enc.encode('hub v1 storage') }, base, 256);
        return subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);
    }
    async function box(key, label, bytes) {
        const nonce = random(12);
        return join(nonce, new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce, additionalData: enc.encode(label) }, key, bytes)));
    }
    async function unbox(key, label, bytes) {
        return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: enc.encode(label) }, key, bytes.slice(12)));
    }
    // The list of what's stored. The front part is readable, since the browser
    // needs the salt to turn the password into the key.
    function packIndex(front, boxed) {
        const h = enc.encode(JSON.stringify(front)), size = new Uint8Array(4);
        new DataView(size.buffer).setUint32(0, h.length);
        return join(size, h, boxed);
    }
    function unpackIndex(bytes) {
        const n = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
        return { front: JSON.parse(dec.decode(bytes.subarray(4, 4 + n))), boxed: bytes.subarray(4 + n) };
    }

    const packet = (kind, data) => join(Uint8Array.of(kind), data instanceof Uint8Array ? data : enc.encode(JSON.stringify(data)));
    const parse = (message) => JSON.parse(dec.decode(message.subarray(1)));

    return { KIND, MIN_ITERATIONS, random, b64, unb64, join, deriveMaster, keepable, sessionKeys, prove, checkProof, sealer, opener, packet, parse, storageKey, box, unbox, packIndex, unpackIndex };
});
