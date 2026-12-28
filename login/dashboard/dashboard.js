// Checks that you're logged in, shows whether the PC is on, and logs you out.
(function () {
    var SERVER = 'https://login-node-tcxf.onrender.com', token = localStorage.getItem('token');
    if (!token) return;                 // the page is already on its way to the login

    function logOut() {
        localStorage.removeItem('token');
        indexedDB.deleteDatabase('hub-files');   // also forget the Files unlock on this device
        location.href = '../';
    }
    document.getElementById('log-out').addEventListener('click', logOut);

    // An old or fake login gets sent back. If the server can't be reached, stay put.
    fetch(SERVER + '/verify', { headers: { authorization: token } }).then(function (r) {
        if (r.status === 401 || r.status === 403) logOut();
    }).catch(function () {});

    var pc = document.getElementById('pc-status');
    pc.textContent = '.. checking pc';
    fetch(SERVER + '/hub/status', { headers: { authorization: token } })
        .then(function (r) { return r.ok ? r.json() : Promise.reject(); })
        .then(function (s) { pc.textContent = s.online ? '.. pc connected' : '.. pc offline'; })
        .catch(function () { pc.textContent = ''; });
})();
