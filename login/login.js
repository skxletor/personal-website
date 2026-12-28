// Checks the username and password with the login server.
// If they're right, the server hands back a "wristband" (a token), which this browser keeps.
(function () {
    var form = document.getElementById('login'), says = document.getElementById('says'), button = form.querySelector('button');

    function tell(text, wrong) { says.textContent = text; says.classList.toggle('error', !!wrong); }

    form.addEventListener('submit', async function (e) {
        e.preventDefault();
        if (button.disabled) return;
        button.disabled = true;
        button.textContent = 'logging in';
        tell('');
        // The server falls asleep when nobody uses it, so say why it's slow.
        var slow = setTimeout(function () { tell('Waking up the server. This can take up to a minute.'); }, 3000);
        try {
            var response = await fetch('https://login-node-tcxf.onrender.com/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: form.username.value, password: form.password.value })
            });
            var data = await response.json();
            if (response.ok) {
                localStorage.setItem('token', data.token);
                location.href = 'dashboard/';
                return;
            }
            tell(data.error || 'Wrong username or password', true);
        } catch (err) {
            tell("Couldn't reach the login server. Try again in a minute.", true);
        } finally {
            clearTimeout(slow);
            button.disabled = false;
            button.textContent = 'log in';
        }
    });
})();
