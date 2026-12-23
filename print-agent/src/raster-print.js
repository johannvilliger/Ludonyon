"use strict";

const fs = require("fs");
const { pdfVersPagesRaster } = require("./pdf-vers-bitmap");
const { construireFluxRaster } = require("./raster-ql");

// Imprime un PDF (ticket) directement au protocole raster Brother QL, sans
// passer par SumatraPDF ni le pilote Windows (voir raster-ql.js pour le
// pourquoi). L'imprimante étant en USB sur ce poste (pas en réseau comme à
// la ludothèque), on ne peut pas ouvrir un simple socket TCP : les octets
// passent par la queue d'impression Windows en mode RAW, via
// @grandchef/node-printer (printDirect).
//
// Risque connu, à vérifier sur place : ce module natif (compilé pour
// Windows/Node) doit être packagé correctement dans l'exécutable pkg (voir
// package.json, "pkg.assets") - jamais testé en conditions réelles (pas de
// Windows ni d'imprimante physique disponibles pour développer ceci).
// IMPRESSION_TICKETS_MODE=pdf (voir index.js) repasse instantanément sur
// l'ancien chemin (SumatraPDF/pilote) si ce module pose un problème de
// chargement ou d'impression une fois sur place.
function printerNatif() {
  // Chargement paresseux : si le module natif ne se charge pas correctement
  // dans l'exécutable pkg, seul le mode raster échoue (avec un message
  // clair), le mode pdf (print.js classique) reste utilisable.
  return require("@grandchef/node-printer");
}

async function imprimerRaster(cheminPdf, nomImprimante, options) {
  const pdf = fs.readFileSync(cheminPdf);
  const pages = await pdfVersPagesRaster(pdf);
  const flux = construireFluxRaster(pages, options);

  const printer = printerNatif();
  await new Promise((resolve, reject) => {
    printer.printDirect({
      data: flux,
      printer: nomImprimante,
      type: "RAW",
      success: () => resolve(),
      error: (err) => reject(err instanceof Error ? err : new Error(String(err))),
    });
  });
}

module.exports = { imprimerRaster };
