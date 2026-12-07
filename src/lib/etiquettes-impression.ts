// Forme du contenu figé dans etiquettes_impression.contenu_json (voir
// migration 0024) — partagée entre l'écriture (caisse/[numero]/actions.ts)
// et la lecture (API /api/etiquettes, consommée par print-agent).
//
// acheteurBenevole : un acheteur bénévole paie le prix catalogue SANS la
// majoration de 10% (voir prixAffiche dans caisse-scanner.tsx et
// encaisserPanier) — prixEncaisse par article n'est alors PAS "prix vendeur
// majoré de 10%" mais déjà le prix vendeur brut. print-agent (voir
// calculerLignes dans ticket-pdf.js) doit le savoir pour ne pas tenter de
// "retrouver" un prix vendeur en divisant par (1 + tauxAchat) un montant qui
// ne contient aucune majoration à retirer, ce qui fausserait chaque ligne
// et ferait apparaître des "frais de fonctionnement" jamais perçus.
export type ContenuTicket = {
  numeroCaisse: number;
  dateVente: string;
  articles: { nom: string; numeroVendeur: number; prixEncaisse: number }[];
  total: number;
  tauxAchat: number;
  acheteurBenevole: boolean;
};
