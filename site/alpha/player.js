/* global document */
const film = document.querySelector('.media video');
const poster = document.querySelector('.media img');

film.addEventListener('loadedmetadata', () => {
  film.hidden = false;
  poster.hidden = true;
});
film.addEventListener('error', () => {
  film.hidden = true;
  poster.hidden = false;
});
film.src = film.dataset.src;
