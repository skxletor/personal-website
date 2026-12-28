// Pressing an email at the bottom of the page copies it.
// The addresses are put together here so spam robots can't read them off the page.
document.querySelectorAll('.copy').forEach(function (button) {
    var shown = button.textContent, back;
    button.addEventListener('click', function () {
        navigator.clipboard.writeText(shown.replace('[at]', String.fromCharCode(64))).then(function () {
            button.textContent = 'copied';
            clearTimeout(back);
            back = setTimeout(function () { button.textContent = shown; }, 1400);
        }, function () { /* the browser said no, so the address just stays there to read */ });
    });
});
