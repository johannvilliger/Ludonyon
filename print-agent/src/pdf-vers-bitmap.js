"use strict";

const path = require("path");
const { pathToFileURL } = require("url");
const { createCanvas } = require("@napi-rs/canvas");
const { PIXELS_LARGEUR_TETE, DPI_LONGUEUR } = require("./raster-ql");

// Convertit un PDF (généré par ticket-pdf.js - une page par bande) en pages
// raster prêtes pour raster-ql.js : on redessine le PDF en bitmap noir et
// blanc (pdf.js + une toile en mémoire), on resserre la largeur pour tenir
// dans les 720 points de la tête d'impression, puis on seuille chaque pixel
// en noir/blanc. Porté depuis LudoApp (src/lib/pdf-vers-bitmap.ts), testé et
// confirmé fonctionnel là-bas sur la même QL-820NWB.

const SEUIL_NOIR = 128;

function seuillerEnBits(ctx, largeur, hauteur) {
  const image = ctx.getImageData(0, 0, largeur, hauteur);
  const octetsParLigne = Math.ceil(largeur / 8);
  const lignes = [];
  for (let y = 0; y < hauteur; y++) {
    const ligne = new Uint8Array(octetsParLigne);
    for (let x = 0; x < largeur; x++) {
      const i = (y * largeur + x) * 4;
      const lum = 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2];
      if (lum < SEUIL_NOIR) ligne[x >> 3] |= 0x80 >> (x & 7);
    }
    lignes.push(ligne);
  }
  return lignes;
}

/** @param {Buffer} pdf */
async function pdfVersPagesRaster(pdf) {
  const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const standardFontDataUrl = `${pathToFileURL(path.join(__dirname, "..", "node_modules/pdfjs-dist/standard_fonts/")).href}/`;
  const doc = await pdfjsLib.getDocument({
    data: new Uint8Array(pdf),
    disableFontFace: true,
    standardFontDataUrl,
  }).promise;

  const pages = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const echelle = DPI_LONGUEUR / 72;
    const viewport = page.getViewport({ scale: echelle });
    const largeurNative = Math.round(viewport.width);
    const hauteur = Math.round(viewport.height);

    const canvas = createCanvas(largeurNative, hauteur);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, largeurNative, hauteur);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;

    let largeurFinale = largeurNative;
    let canvasFinal = canvas;
    if (largeurNative > PIXELS_LARGEUR_TETE) {
      largeurFinale = PIXELS_LARGEUR_TETE;
      canvasFinal = createCanvas(largeurFinale, hauteur);
      const ctxFinal = canvasFinal.getContext("2d");
      ctxFinal.imageSmoothingEnabled = false;
      ctxFinal.drawImage(canvas, 0, 0, largeurNative, hauteur, 0, 0, largeurFinale, hauteur);
    }

    pages.push({
      largeurPoints: largeurFinale,
      lignes: seuillerEnBits(canvasFinal.getContext("2d"), largeurFinale, hauteur),
    });
  }
  return pages;
}

module.exports = { pdfVersPagesRaster };
