// Marks the section being read in the contents list, and folds the list away on small screens
(function () {
  var details = document.querySelector('aside details');
  if (matchMedia('(max-width: 832px)').matches) details.open = false;

  var links = Array.from(details.querySelectorAll('a'));
  var sections = links.map(function (link) {
    return document.getElementById(link.hash.slice(1));
  });
  function mark() {
    var current = -1;
    sections.forEach(function (section, index) {
      if (section.getBoundingClientRect().top < 120) current = index;
    });
    if (innerHeight + scrollY >= document.body.scrollHeight - 2) current = links.length - 1;
    links.forEach(function (link, index) {
      if (index === current) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    });
  }
  addEventListener('scroll', mark, { passive: true });
  mark();
})();
