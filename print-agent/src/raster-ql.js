"use strict";

// Construit le flux d'octets du protocole raster Brother QL (QL-820NWB...),
// pour imprimer directement point par point plutôt que de laisser
// SumatraPDF + le pilote Windows interpréter un PDF - voir print.js pour le
// pourquoi (le pilote impose une longueur de coupe fixe qu'il n'ajuste
// jamais au contenu).
//
// Porté depuis LudoApp (src/lib/raster-ql.ts), où la même QL-820NWB a été
// testée et confirmée fonctionnelle avec ce protocole (orientation, coupe,
// lisibilité toutes correctes) après deux correctifs appris sur place :
// 1. chaque ligne doit être recomposée à l'envers (l'imprimante la lit en
//    miroir gauche-droite sinon) ;
// 2. la commande ESC i A (couperChaqueEtiquette) est nécessaire en plus du
//    bit "découpe automatique" de modesDivers(), sinon pas de coupe du tout.
// Les deux sont déjà intégrés ci-dessous. Reste à confirmer ici : le rouleau
// est en 54mm (pas 62mm comme à la ludothèque) et l'imprimante est en USB
// (pas réseau) - voir raster-print.js pour l'envoi des octets.

const TOTAL_DOTS = 720; // largeur fixe de la tête d'impression (toutes les QL de cette gamme).
const DPI = 300; // résolution le long du ruban (sens de l'avance) - fixe.

function invalider() {
  return Buffer.alloc(200, 0);
}

function initialiser() {
  return Buffer.from([0x1b, 0x40]); // ESC @
}

function basculerModeRaster() {
  return Buffer.from([0x1b, 0x69, 0x61, 0x01]); // ESC i a {1} : mode raster.
}

function infosImpression(largeurMm, nbLignes) {
  const buf = Buffer.alloc(13);
  buf[0] = 0x1b;
  buf[1] = 0x69;
  buf[2] = 0x7a;
  buf[3] = 0x8e; // drapeaux valides : type de média + largeur + longueur + reprise après erreur.
  buf[4] = 0x0a; // type de média : ruban continu.
  buf[5] = largeurMm;
  buf[6] = 0; // longueur en mm : 0 pour un ruban continu.
  buf.writeUInt32LE(nbLignes, 7);
  buf[11] = 0;
  buf[12] = 0;
  return buf;
}

function modesDivers() {
  // bit 6 (0x40) = découpe automatique, bit 7 (0x80) = miroir (désactivé).
  return Buffer.from([0x1b, 0x69, 0x4d, 0x40]);
}

function couperChaqueEtiquette() {
  // ESC i A n=1 : coupe après chaque bande - nécessaire en plus du bit
  // ci-dessus (constaté sur la QL-820NWB de la ludothèque : sans cette
  // commande, aucune coupe ne se produit).
  return Buffer.from([0x1b, 0x69, 0x41, 0x01]);
}

function margeAvance(points) {
  const buf = Buffer.alloc(5);
  buf[0] = 0x1b;
  buf[1] = 0x69;
  buf[2] = 0x64;
  buf.writeUInt16LE(points, 3);
  return buf;
}

function pasDeCompression() {
  return Buffer.from([0x4d, 0x00]);
}

function ligneRaster(ligne) {
  return Buffer.concat([Buffer.from([0x67, 0x00, ligne.length]), ligne]);
}

function commandeImpression(derniere) {
  return Buffer.from([derniere ? 0x1a : 0x0c]);
}

function construireLigne(bits, largeurPoints) {
  const octetsParLigne = Math.ceil(TOTAL_DOTS / 8);
  const buf = Buffer.alloc(octetsParLigne, 0);
  const decalage = Math.floor((TOTAL_DOTS - largeurPoints) / 2);
  // Ligne recomposée à l'envers (voir l'en-tête du fichier) : x=0 du bitmap
  // d'origine (bord gauche du PDF) doit finir à droite dans ce qu'on envoie.
  for (let x = 0; x < largeurPoints && x < bits.length * 8; x++) {
    const xSource = largeurPoints - 1 - x;
    const bit = (bits[xSource >> 3] >> (7 - (xSource & 7))) & 1;
    if (!bit) continue;
    const xTete = x + decalage;
    buf[xTete >> 3] |= 0x80 >> (xTete & 7);
  }
  return buf;
}

/**
 * @param {{largeurPoints: number, lignes: Uint8Array[]}[]} pages
 * @param {{largeurRubanMm?: number, avanceMm?: number}} [options]
 */
function construireFluxRaster(pages, options) {
  const largeurRubanMm = (options && options.largeurRubanMm) || 54;
  const avanceMm = (options && options.avanceMm) || 3;
  const avancePoints = Math.round((avanceMm * DPI) / 25.4);

  const morceaux = [invalider(), initialiser(), basculerModeRaster()];
  pages.forEach((page, i) => {
    morceaux.push(infosImpression(largeurRubanMm, page.lignes.length));
    morceaux.push(modesDivers());
    morceaux.push(couperChaqueEtiquette());
    morceaux.push(margeAvance(avancePoints));
    morceaux.push(pasDeCompression());
    for (const ligneBits of page.lignes) {
      morceaux.push(ligneRaster(construireLigne(ligneBits, page.largeurPoints)));
    }
    morceaux.push(commandeImpression(i === pages.length - 1));
  });

  return Buffer.concat(morceaux);
}

module.exports = { construireFluxRaster, PIXELS_LARGEUR_TETE: TOTAL_DOTS, DPI_LONGUEUR: DPI };
