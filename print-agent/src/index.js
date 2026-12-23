"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { genererTicketsPdf, LONGUEUR_MAX_MM_DEFAUT } = require("./ticket-pdf");
const { genererEtiquettesPdf } = require("./etiquettes-pdf");
const { imprimer } = require("./print");
const { imprimerRaster } = require("./raster-print");
const { getPrinters } = require("pdf-to-printer");

// Dans un .exe empaqueté (voir pkg dans package.json), __dirname pointe
// dans le système de fichiers virtuel du snapshot — config.json doit être
// lu à côté du VRAI .exe (process.execPath), jamais embarqué dedans,
// puisqu'il contient le secret de ce poste et doit rester modifiable après
// la construction du .exe.
function dossierExecutable() {
  return process.pkg ? path.dirname(process.execPath) : path.join(__dirname, "..");
}

// Copie de chaque ticket généré, conservée à côté de l'exécutable (jamais
// supprimée automatiquement) — permet de rejouer une impression manuellement
// (double-clic, ou "Imprimer" depuis un lecteur PDF) pour déboguer un
// problème d'impression sans attendre qu'une nouvelle vente en génère un.
function dossierTickets() {
  const dossier = path.join(dossierExecutable(), "tickets");
  if (!fs.existsSync(dossier)) fs.mkdirSync(dossier, { recursive: true });
  return dossier;
}

function chargerConfig() {
  const chemin = path.join(dossierExecutable(), "config.json");
  if (!fs.existsSync(chemin)) {
    console.error(
      `Fichier config.json introuvable (${chemin}).\n` +
        "Copiez config.example.json vers config.json à côté de l'exécutable et remplissez-le " +
        "(adresse du site, code print-agent depuis le dashboard, nom exact de l'imprimante).",
    );
    process.exit(1);
  }
  const config = JSON.parse(fs.readFileSync(chemin, "utf8"));
  for (const champ of ["siteUrl", "codeImpression"]) {
    if (!config[champ]) {
      console.error(`config.json : le champ "${champ}" est manquant ou vide.`);
      process.exit(1);
    }
  }
  // printerName (tickets) et printerNameEtiquettes (étiquettes articles)
  // sont chacun indépendamment optionnels — ce poste peut ne gérer qu'une
  // seule des deux imprimantes — mais il en faut au moins une, sinon ce
  // programme n'a rien à faire.
  if (!config.printerName && !config.printerNameEtiquettes) {
    console.error(
      'config.json : au moins un des champs "printerName" (tickets) ou "printerNameEtiquettes" (étiquettes) doit être renseigné.',
    );
    process.exit(1);
  }
  return config;
}

async function recupererTicketsEnAttente(config) {
  const reponse = await fetch(`${config.siteUrl.replace(/\/$/, "")}/api/etiquettes/en-attente`, {
    headers: { "X-Code-Impression": config.codeImpression },
  });
  if (!reponse.ok) {
    throw new Error(`GET /api/etiquettes/en-attente a répondu ${reponse.status}`);
  }
  const donnees = await reponse.json();
  return donnees.tickets;
}

async function marquerStatut(config, id, statut) {
  await fetch(`${config.siteUrl.replace(/\/$/, "")}/api/etiquettes/${id}/statut`, {
    method: "POST",
    headers: { "X-Code-Impression": config.codeImpression, "Content-Type": "application/json" },
    body: JSON.stringify({ statut }),
  });
}

async function recupererFeuillesEnAttente(config) {
  const reponse = await fetch(`${config.siteUrl.replace(/\/$/, "")}/api/etiquettes-articles/en-attente`, {
    headers: { "X-Code-Impression": config.codeImpression },
  });
  if (!reponse.ok) {
    throw new Error(`GET /api/etiquettes-articles/en-attente a répondu ${reponse.status}`);
  }
  const donnees = await reponse.json();
  return donnees.feuilles;
}

async function marquerStatutFeuille(config, id, statut) {
  await fetch(`${config.siteUrl.replace(/\/$/, "")}/api/etiquettes-articles/${id}/statut`, {
    method: "POST",
    headers: { "X-Code-Impression": config.codeImpression, "Content-Type": "application/json" },
    body: JSON.stringify({ statut }),
  });
}

// Documents déjà rendus en PDF côté serveur (voir migration 0039) —
// contrairement aux tickets et aux étiquettes articles, rien n'est
// reconstruit ici : le PDF base64 reçu est décodé et envoyé tel quel à
// l'imprimante. Sert pour des documents rares (clôture de vente) imprimés
// sur la même imprimante à étiquettes que printerNameEtiquettes.
async function recupererDocumentsEnAttente(config) {
  const reponse = await fetch(`${config.siteUrl.replace(/\/$/, "")}/api/documents-impression/en-attente`, {
    headers: { "X-Code-Impression": config.codeImpression },
  });
  if (!reponse.ok) {
    throw new Error(`GET /api/documents-impression/en-attente a répondu ${reponse.status}`);
  }
  const donnees = await reponse.json();
  return donnees.documents;
}

async function marquerStatutDocument(config, id, statut) {
  await fetch(`${config.siteUrl.replace(/\/$/, "")}/api/documents-impression/${id}/statut`, {
    method: "POST",
    headers: { "X-Code-Impression": config.codeImpression, "Content-Type": "application/json" },
    body: JSON.stringify({ statut }),
  });
}

async function traiterEtiquettesUnTour(config) {
  let feuilles;
  try {
    feuilles = await recupererFeuillesEnAttente(config);
  } catch (err) {
    console.error("Erreur de récupération des étiquettes en attente :", err.message);
    return;
  }

  for (const feuille of feuilles) {
    console.log(`Étiquettes ${feuille.id} (vendeur ${feuille.contenu.numeroVendeur}) — impression…`);
    let cheminPdf = null;
    try {
      cheminPdf = await genererEtiquettesPdf(feuille.contenu, feuille.id);
      await imprimer(cheminPdf, config.printerNameEtiquettes);
      await marquerStatutFeuille(config, feuille.id, "imprimee");
      console.log("  -> imprimé.");
    } catch (err) {
      console.error("  -> échec :", err && err.message ? err.message : String(err));
      await marquerStatutFeuille(config, feuille.id, "echec").catch(() => {});
    } finally {
      if (cheminPdf) fs.unlink(cheminPdf, () => {});
    }
  }
}

async function traiterDocumentsUnTour(config) {
  let documents;
  try {
    documents = await recupererDocumentsEnAttente(config);
  } catch (err) {
    console.error("Erreur de récupération des documents en attente :", err.message);
    return;
  }

  for (const document of documents) {
    console.log(`Document ${document.id} (${document.nomFichier}) — impression…`);
    const cheminPdf = path.join(os.tmpdir(), `document-${document.id}.pdf`);
    try {
      fs.writeFileSync(cheminPdf, Buffer.from(document.pdfBase64, "base64"));
      await imprimer(cheminPdf, config.printerNameEtiquettes);
      await marquerStatutDocument(config, document.id, "imprimee");
      console.log("  -> imprimé.");
    } catch (err) {
      console.error("  -> échec :", err && err.message ? err.message : String(err));
      await marquerStatutDocument(config, document.id, "echec").catch(() => {});
    } finally {
      fs.unlink(cheminPdf, () => {});
    }
  }
}

async function traiterUnTour(config) {
  if (config.printerName) await traiterTicketsUnTour(config);
  if (config.printerNameEtiquettes) {
    await traiterEtiquettesUnTour(config);
    await traiterDocumentsUnTour(config);
  }
}

// Mode raster (défaut) : on imprime directement au protocole de
// l'imprimante (voir raster-print.js), qui respecte exactement le nombre de
// lignes du ticket - plus besoin de découper en bandes "longueurMaxMm" pour
// contourner une longueur fixe imposée par le pilote, puisqu'on ne passe
// plus par lui. On demande donc à genererTicketsPdf une seule "bande" en lui
// donnant une limite très large (jamais atteinte par un vrai ticket de
// troc), plutôt que de changer sa logique de découpage (gardée telle
// quelle pour le mode pdf, qui en a toujours besoin).
const LONGUEUR_SANS_LIMITE_MM = 2000;

function modeImpressionTickets(config) {
  return config.modeImpressionTickets === "pdf" ? "pdf" : "raster";
}

async function traiterTicketsUnTour(config) {
  let tickets;
  try {
    tickets = await recupererTicketsEnAttente(config);
  } catch (err) {
    console.error("Erreur de récupération des tickets en attente :", err.message);
    return;
  }

  const mode = modeImpressionTickets(config);

  for (const ticket of tickets) {
    console.log(`Ticket ${ticket.id} (caisse ${ticket.contenu.numeroCaisse}) — impression (mode ${mode})…`);
    let cheminsPdf = [];
    try {
      const longueurMax = mode === "raster" ? LONGUEUR_SANS_LIMITE_MM : config.longueurMaxMm;
      cheminsPdf = await genererTicketsPdf(ticket.contenu, ticket.id, longueurMax);
      if (cheminsPdf.length > 1) {
        console.log(`  -> ticket découpé en ${cheminsPdf.length} bandes (trop long pour longueurMaxMm).`);
      }
      for (const [i, cheminPdf] of cheminsPdf.entries()) {
        const cheminArchive = path.join(dossierTickets(), `ticket-${ticket.id}-${i + 1}.pdf`);
        fs.copyFileSync(cheminPdf, cheminArchive);
        console.log(`  -> PDF enregistré : ${cheminArchive}`);
        if (mode === "raster") {
          await imprimerRaster(cheminPdf, config.printerName, {
            largeurRubanMm: config.largeurRubanMm,
            avanceMm: config.avanceMm,
          });
        } else {
          await imprimer(cheminPdf, config.printerName);
        }
      }
      await marquerStatut(config, ticket.id, "imprimee");
      console.log("  -> imprimé.");
    } catch (err) {
      console.error("  -> échec :", err && err.message ? err.message : String(err));
      await marquerStatut(config, ticket.id, "echec").catch(() => {});
    } finally {
      for (const cheminPdf of cheminsPdf) fs.unlink(cheminPdf, () => {});
    }
  }
}

async function boucle(config) {
  // Intentionnellement infinie : ce programme est fait pour tourner sans
  // surveillance toute la durée du troc, jamais un run-once.
  for (;;) {
    await traiterUnTour(config);
    await new Promise((resolve) => setTimeout(resolve, config.pollIntervalMs || 5000));
  }
}

// Diagnostic (lancer avec --imprimantes) : liste les imprimantes vues par
// Windows et les formats de support ("PrinterPaperNames") que leur pilote
// annonce — utile pour repérer le nom exact du format "bande continue" à
// sélectionner dans les préférences d'impression, plutôt qu'un format
// découpé à longueur fixe qui tronquerait les tickets longs.
async function listerImprimantes() {
  const imprimantes = await getPrinters();
  if (imprimantes.length === 0) {
    console.log("Aucune imprimante trouvée par Windows.");
    return;
  }
  for (const imp of imprimantes) {
    console.log(`\n${imp.name}`);
    console.log(`  Formats de support : ${imp.paperSizes.join(", ") || "(aucun renvoyé)"}`);
  }
}

async function main() {
  if (process.argv.includes("--imprimantes")) {
    await listerImprimantes();
    return;
  }
  const config = chargerConfig();
  console.log(`print-agent démarré — site : ${config.siteUrl}`);
  if (config.printerName) {
    const mode = modeImpressionTickets(config);
    if (mode === "raster") {
      console.log(
        `  tickets   -> imprimante "${config.printerName}" — mode raster direct ` +
          `(ruban ${config.largeurRubanMm || 54}mm, pas de limite de longueur, pas besoin de régler "Longueur" dans le pilote)`,
      );
    } else {
      console.log(
        `  tickets   -> imprimante "${config.printerName}" — mode pdf (SumatraPDF/pilote), longueur max : ` +
          `${config.longueurMaxMm || LONGUEUR_MAX_MM_DEFAUT}mm (doit correspondre à "Longueur" dans les préférences d'impression Windows)`,
      );
    }
  }
  if (config.printerNameEtiquettes) {
    console.log(`  étiquettes -> imprimante "${config.printerNameEtiquettes}"`);
  }
  await boucle(config);
}

main().catch((err) => {
  console.error("Erreur fatale :", err);
  process.exit(1);
});
