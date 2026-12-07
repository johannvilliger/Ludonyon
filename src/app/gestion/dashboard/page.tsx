import { redirect } from "next/navigation";
import Link from "next/link";
import { query, queryOne } from "@/lib/db";
import { arrondiCentimes, formaterMontant } from "@/lib/argent";
import { dashboardEstConnecte } from "@/lib/gestion";
import { qrAvecLogoDataUrl } from "@/lib/qr-logo";
import { listerSessionsActives } from "@/lib/sessions-actives";
import { urlAbsolue } from "@/lib/url";
import {
  changerPhase,
  deconnecterCaisse,
  modifierCodeAccueil,
  modifierCodeCaisse,
  modifierCodeDashboard,
  modifierCodeImpression,
  modifierDateOuverture,
  modifierDateRecuperation,
  modifierMessageDepotTermine,
  modifierMessageFinTroc,
  refuserConnexionCaisse,
  validerConnexionCaisse,
  type ModeVerrouillage,
  type Phase,
} from "./actions";
import { AutoRefresh } from "./auto-refresh";
import { ClotureCaisseVideButton } from "./cloture-caisse-vide-button";
import { ClotureVenteButton } from "./cloture-vente-button";
import { CodeEditor } from "./code-editor";
import { DateOuvertureEditor } from "./date-ouverture-editor";
import { EditionForm } from "./edition-form";
import { EditionPanel } from "./edition-panel";
import { LienAccesButton } from "./lien-acces-button";
import { MessageEditor } from "./message-editor";
import { InscriptionsFermeesButton } from "./inscriptions-fermees-button";
import { ModificationsBloqueesButton } from "./modifications-bloquees-button";
import { PhaseButton } from "./phase-button";
import { PurgerFileAttenteButton } from "./purger-file-attente-button";
import { PurgerEtiquettesFileAttenteButton } from "./purger-etiquettes-file-attente-button";
import { RelancerEchecsButton } from "./relancer-echecs-button";
import { RelancerEtiquettesEchecsButton } from "./relancer-etiquettes-echecs-button";
import { RefreshPauseProvider } from "./refresh-pause-context";
import { ReouvrirCaisseButton } from "./reouvrir-caisse-button";
import { SauvegardeButton } from "./sauvegarde-button";
import { SupprimerEditionButton } from "./supprimer-edition-button";
import { TerminerEditionButton } from "./terminer-edition-button";
import { VidageForm } from "./vidage-form";

export const dynamic = "force-dynamic";

const SEUIL_ALERTE_CAISSE = 2000;

type Edition = { id: string; annee: number; phase: Phase };
type Parametres = {
  code_dashboard: string;
  code_accueil: string;
  code_impression: string;
  mode_verrouillage: ModeVerrouillage;
  date_ouverture_troc: string | null;
  date_recuperation_invendus: string | null;
  message_depot_termine: string | null;
  message_fin_troc: string | null;
  modifications_bloquees: number;
  inscriptions_fermees: number;
  derniere_sauvegarde_le: string | null;
};
type PosteLigne = {
  poste_id: string;
  numero: number;
  code_acces: string;
  type: "vente" | "remboursement";
  connecte: number;
  demande_en_attente: number;
  caisse_id: string | null;
  cloturee: number;
  fond_initial: number | null;
  montant_cloture: number | null;
  total_ventes: number;
  total_vidages: number;
  nb_articles_vendus: number;
};
type Totaux = { total_encaisse: number; total_du_vendeurs: number };

const LABELS_PHASE: Record<Phase, string> = {
  depot: "Dépôt en ligne",
  reception: "Réception",
  caisse: "Caisse",
  post_vente: "Post-vente",
};
const ORDRE_PHASES: Phase[] = ["depot", "reception", "caisse", "post_vente"];

function texteDerniereSauvegarde(dateStr: string | null): { texte: string; ancienne: boolean } {
  if (!dateStr) return { texte: "jamais", ancienne: true };
  const minutes = Math.max(0, Math.round((Date.now() - new Date(dateStr.replace(" ", "T")).getTime()) / 60000));
  const ancienne = minutes >= 60;
  if (minutes < 1) return { texte: "à l'instant", ancienne };
  if (minutes < 60) return { texte: `il y a ${minutes} min`, ancienne };
  return { texte: `il y a ${Math.round(minutes / 60)} h`, ancienne };
}

export default async function DashboardGestionPage() {
  if (!(await dashboardEstConnecte())) redirect("/gestion");

  const edition = await queryOne<Edition>("SELECT id, annee, phase FROM editions WHERE active_flag = 1");
  const editionsTerminees = edition
    ? []
    : await query<{ id: string; annee: number }>(
        "SELECT id, annee FROM editions WHERE active_flag IS NULL ORDER BY annee DESC",
      );
  const parametres = await queryOne<Parametres>(
    "SELECT code_dashboard, code_accueil, code_impression, mode_verrouillage, date_ouverture_troc, date_recuperation_invendus, message_depot_termine, message_fin_troc, modifications_bloquees, inscriptions_fermees, derniere_sauvegarde_le FROM parametres_gestion WHERE id = 1",
  );
  const postes = await query<PosteLigne>(
    `SELECT
       pc.id AS poste_id,
       pc.numero,
       pc.code_acces,
       pc.type,
       pc.connecte,
       pc.demande_en_attente,
       c.id AS caisse_id,
       COALESCE(c.cloturee, 0) AS cloturee,
       c.fond_initial,
       c.montant_cloture,
       COALESCE(SUM(va.prix_encaisse), 0) AS total_ventes,
       COALESCE((SELECT SUM(mc.montant) FROM mouvements_caisse mc WHERE mc.caisse_id = c.id), 0) AS total_vidages,
       COUNT(va.id) AS nb_articles_vendus
     FROM postes_caisse pc
     LEFT JOIN caisses c ON c.poste_caisse_id = pc.id AND c.edition_id = ?
     LEFT JOIN ventes v ON v.caisse_id = c.id
     LEFT JOIN vente_articles va ON va.vente_id = v.id
     GROUP BY pc.id, pc.numero, pc.code_acces, pc.type, pc.connecte, pc.demande_en_attente, c.id, c.cloturee, c.fond_initial, c.montant_cloture
     ORDER BY pc.numero`,
    [edition?.id ?? null],
  );

  // Lien/QR magique par poste (accueil, caisses) : connecte directement
  // sans retaper le code — voir /gestion/acces/[code]. urlAbsolue() dépend
  // d'en-têtes de requête donc force-dynamic (déjà le cas ci-dessus) est
  // requis.
  const postesAvecLiens = await Promise.all(
    postes.map(async (p) => {
      const lien = await urlAbsolue(`/gestion/acces/${encodeURIComponent(p.code_acces)}`);
      return { ...p, lienAcces: lien, qrAcces: await qrAvecLogoDataUrl(lien) };
    }),
  );

  const accueilLien = parametres ? await urlAbsolue(`/gestion/acces/${encodeURIComponent(parametres.code_accueil)}`) : null;
  const accueilQr = accueilLien ? await qrAvecLogoDataUrl(accueilLien) : null;

  const posteRemboursement = postes.find((p) => p.type === "remboursement") ?? null;
  const remboursementsTotal = posteRemboursement?.caisse_id
    ? await queryOne<{ total: number; nb: number }>(
        `SELECT COALESCE(SUM(va.prix_encaisse), 0) AS total, COUNT(*) AS nb
         FROM remboursements r JOIN vente_articles va ON va.id = r.vente_article_id
         WHERE r.caisse_id = ?`,
        [posteRemboursement.caisse_id],
      )
    : null;

  // Un vendeur marqué absent (no-show confirmé, voir migration 0037) sort de
  // tous les comptes ci-dessous — sa liste/ses articles restent en base,
  // juste exclus des statistiques de réception.
  const controlesManquants = edition
    ? await queryOne<{ nb: number }>(
        "SELECT COUNT(*) AS nb FROM participations WHERE edition_id = ? AND statut = 'liste_soumise' AND absent = 0",
        [edition.id],
      )
    : null;
  const nbControlesManquants = Number(controlesManquants?.nb ?? 0);

  // "Venu" = a soumis sa liste ET est passé par le contrôle accueil (tout
  // statut au-delà de liste_soumise) — un vendeur qui n'est jamais venu
  // reste bloqué sur liste_soumise indéfiniment, à moins d'être marqué absent.
  const totalVendeurs = edition
    ? await queryOne<{ nb: number }>(
        "SELECT COUNT(*) AS nb FROM participations WHERE edition_id = ? AND absent = 0",
        [edition.id],
      )
    : null;
  const nbTotalVendeurs = Number(totalVendeurs?.nb ?? 0);
  const nbVendeursVenus = nbTotalVendeurs - nbControlesManquants;

  // "En salle" = passé par la réception, qu'il soit encore en stock (recu)
  // ou déjà vendu/invendu — distinct de "en attente" (non_recu, jamais
  // présenté à l'accueil) et "refusé" (repris par le vendeur, jamais en
  // vente). Répond directement à "combien d'articles sont réellement dans
  // la salle" quand des vendeurs ne sont pas venus.
  const statutsArticles = edition
    ? await queryOne<{ valides: number; en_attente: number; refuses: number; total: number }>(
        `SELECT
           COALESCE(SUM(a.statut IN ('recu', 'vendu', 'invendu')), 0) AS valides,
           COALESCE(SUM(a.statut = 'non_recu'), 0) AS en_attente,
           COALESCE(SUM(a.statut = 'refuse'), 0) AS refuses,
           COUNT(*) AS total
         FROM articles a JOIN participations p ON p.id = a.participation_id
         WHERE p.edition_id = ? AND p.absent = 0`,
        [edition.id],
      )
    : null;
  const nbArticlesValides = Number(statutsArticles?.valides ?? 0);
  const nbArticlesEnAttente = Number(statutsArticles?.en_attente ?? 0);
  const nbArticlesRefuses = Number(statutsArticles?.refuses ?? 0);
  const nbArticlesTotal = Number(statutsArticles?.total ?? 0);

  // LEFT JOIN vente_articles (pas INNER) : un article marqué vendu "à la
  // main" lors d'une correction de clôture (voir migration 0040,
  // vendu_manuellement) n'a jamais de ligne vente_articles derrière — doit
  // compter dans total_du_vendeurs (on le doit au vendeur) mais jamais dans
  // total_encaisse (aucun argent réel collecté pour lui). SUM ignore les
  // NULL, donc total_encaisse reste exact malgré le LEFT JOIN.
  //
  // va.remboursee_le IS NULL : un article remboursé PUIS revendu a deux
  // lignes vente_articles (l'ancienne remboursée jamais supprimée, voir
  // remboursements/actions.ts, + la nouvelle vente) — sans ce filtre, les
  // deux matchent le même article via LEFT JOIN et total_encaisse comptait
  // l'ancienne vente déjà remboursée en plus de la nouvelle.
  //
  // 901/902 (Ludothèque, Dons Ludothèque) traités comme n'importe quel
  // vendeur bénévole (prix plein dû), jamais comme du bénéfice gratuit :
  // "Bénéfice" ne doit représenter QUE la commission à 10% (achat + vente),
  // rien d'autre. Exception : un objet donné GRATUITEMENT à un acheteur
  // bénévole (prix_encaisse = 0, uniquement possible pour 901/902) ne doit
  // jamais rien devoir — jamais confondu avec une correction manuelle
  // (va.id NULL ci-dessus), où le prix plein reste dû malgré l'absence de
  // vraie vente.
  const totaux = edition
    ? await queryOne<Totaux>(
        `SELECT
           COALESCE(SUM(va.prix_encaisse), 0) AS total_encaisse,
           COALESCE(SUM(
             CASE
               WHEN va.id IS NOT NULL AND va.prix_encaisse = 0 THEN 0
               WHEN p.numero_vendeur IN (901, 902) OR p.est_benevole = 1 THEN a.prix
               ELSE ROUND(a.prix * (1 - e.taux_vendeur), 2)
             END
           ), 0) AS total_du_vendeurs
         FROM articles a
         JOIN participations p ON p.id = a.participation_id
         JOIN editions e ON e.id = p.edition_id
         LEFT JOIN vente_articles va ON va.article_id = a.id AND va.remboursee_le IS NULL
         WHERE p.edition_id = ? AND a.statut = 'vendu'`,
        [edition.id],
      )
    : null;

  const totalEncaisse = Number(totaux?.total_encaisse ?? 0);
  const totalDuVendeurs = Number(totaux?.total_du_vendeurs ?? 0);
  const benefice = arrondiCentimes(totalEncaisse - totalDuVendeurs);

  const demandes = postes.filter((p) => p.demande_en_attente);
  const connectees = postes.filter((p) => p.connecte);
  const postesVente = postes.filter((p) => p.type === "vente");
  const postesActifs = postesVente.filter((p) => !p.cloturee);
  const postesClotures = postesVente.filter((p) => p.cloturee);

  // Signal fiable d'une clôture déjà lancée : lancerClotureVente est le seul
  // endroit qui bascule des articles en "invendu" (voir actions.ts) — permet
  // de proposer un lien permanent vers les étiquettes/PDF sans devoir
  // relancer la clôture juste pour les revoir.
  const clotureDejaLancee = edition
    ? await queryOne<{ id: string }>(
        `SELECT a.id FROM articles a JOIN participations p ON p.id = a.participation_id
         WHERE p.edition_id = ? AND a.statut = 'invendu' LIMIT 1`,
        [edition.id],
      )
    : null;

  // File d'attente de print-agent (voir migration 0024) : pas de filtre par
  // édition, une étiquette non récupérée reste un problème même après la
  // fin de l'édition qui l'a produite.
  const etiquettesImpression = await queryOne<{ en_attente: number; echec: number }>(
    `SELECT
       COALESCE(SUM(statut = 'en_attente'), 0) AS en_attente,
       COALESCE(SUM(statut = 'echec'), 0) AS echec
     FROM etiquettes_impression`,
  );

  const etiquettesArticlesImpression = await queryOne<{ en_attente: number; echec: number }>(
    `SELECT
       COALESCE(SUM(statut = 'en_attente'), 0) AS en_attente,
       COALESCE(SUM(statut = 'echec'), 0) AS echec
     FROM etiquettes_articles_impression`,
  );

  const sessionsActives = await listerSessionsActives();

  const messagesNonTraites = await queryOne<{ total: number }>(
    "SELECT COUNT(*) AS total FROM messages_assistant WHERE traite = 0",
  );

  return (
    <RefreshPauseProvider>
    <main className="mx-auto w-full max-w-[1600px] px-6 py-12">
      <AutoRefresh />

      <div className="flex items-center justify-between">
        <h1 className="text-3xl font-semibold tracking-tight">Dashboard</h1>
        <div className="flex gap-4">
          <Link href="/gestion/dashboard/bilans" className="text-sm text-zinc-500 hover:underline">
            Bilans →
          </Link>
          <Link href="/gestion/dashboard/benevoles" className="text-sm text-zinc-500 hover:underline">
            Bénévoles →
          </Link>
          <Link href="/gestion/dashboard/vendeurs" className="text-sm text-zinc-500 hover:underline">
            Vendeurs →
          </Link>
          <Link href="/gestion/dashboard/articles" className="text-sm text-zinc-500 hover:underline">
            Articles →
          </Link>
          <Link href="/gestion/dashboard/statistiques" className="text-sm text-zinc-500 hover:underline">
            Visiteurs →
          </Link>
          <Link href="/gestion/dashboard/messages" prefetch={false} className="text-sm text-zinc-500 hover:underline">
            Messages
            {Boolean(messagesNonTraites?.total) && (
              <span className="ml-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">
                {messagesNonTraites?.total}
              </span>
            )}{" "}
            →
          </Link>
        </div>
      </div>

      {/* Sessions actives : formulaires de dépôt/modification de liste
          actuellement ouverts (voir sessions-actives.ts) — à vérifier avant
          tout déploiement ou redémarrage du site, pour ne pas couper un
          vendeur en plein remplissage. Se met à jour tout seul via
          AutoRefresh ci-dessus, pas de polling dédié. */}
      <section className="mt-6">
        {sessionsActives.length === 0 ? (
          <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-800">
            Aucune activité en cours — redémarrage sans risque.
          </div>
        ) : (
          <div className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <p className="font-medium">
              ⚠ {sessionsActives.length} session{sessionsActives.length > 1 ? "s" : ""} active
              {sessionsActives.length > 1 ? "s" : ""} — attendez avant de déployer ou redémarrer.
            </p>
            <ul className="mt-1.5 space-y-0.5">
              {sessionsActives.map((s, i) => (
                <li key={i}>{s.label}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Édition */}
      <section className="mt-8">
        <h2 className="text-lg font-medium">Édition</h2>
        {!edition && (
          <div className="mt-3">
            <p className="text-sm text-zinc-500">Aucune édition active.</p>
            <div className="mt-3">
              <EditionForm />
            </div>
            {editionsTerminees.length > 0 && (
              <div className="mt-6">
                <h3 className="text-sm font-medium text-zinc-500">
                  Éditions terminées (bloquent la réutilisation de leur année)
                </h3>
                <ul className="mt-2 divide-y divide-zinc-200 rounded-md border border-zinc-200">
                  {editionsTerminees.map((e) => (
                    <li key={e.id} className="flex items-center justify-between px-4 py-3 text-sm">
                      <span>{e.annee}</span>
                      <div className="flex items-center gap-3">
                        <Link
                          href={`/gestion/dashboard/bilans/${e.id}`}
                          className="text-zinc-500 hover:underline"
                        >
                          Bilan →
                        </Link>
                        <SupprimerEditionButton editionId={e.id} annee={e.annee} />
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        {edition && (
          <div className="mt-3">
            <EditionPanel resume={`Édition ${edition.annee} — phase actuelle : ${LABELS_PHASE[edition.phase]}`}>
              <div className="flex flex-wrap gap-2">
                {ORDRE_PHASES.map((phase) => (
                  <PhaseButton
                    key={phase}
                    phase={phase}
                    label={LABELS_PHASE[phase]}
                    active={phase === edition.phase}
                    onChange={changerPhase}
                    avertissement={
                      phase === "caisse" && edition.phase === "reception" && nbControlesManquants > 0
                        ? `${nbControlesManquants} vendeur${nbControlesManquants > 1 ? "s" : ""} sans contrôle. Vous pourrez faire les contrôles manquants plus tard depuis la liste des vendeurs.`
                        : undefined
                    }
                    bloque={
                      phase === "post_vente" && postesActifs.length > 0
                        ? `Impossible de passer en post-vente : ${postesActifs.length} caisse${postesActifs.length > 1 ? "s" : ""} de vente encore ouverte${postesActifs.length > 1 ? "s" : ""} (n° ${postesActifs.map((p) => p.numero).join(", ")}). Clôturez-les d'abord depuis la caisse, ou depuis ce dashboard si elles sont restées à zéro.`
                        : undefined
                    }
                  />
                ))}
              </div>
              {edition.phase === "post_vente" && (
                <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-zinc-200 pt-4">
                  <ClotureVenteButton />
                  {clotureDejaLancee && (
                    <Link
                      href="/gestion/dashboard/cloture-vente"
                      className="rounded-md border border-zinc-300 px-4 py-2 text-sm hover:border-zinc-400"
                    >
                      Documents de clôture →
                    </Link>
                  )}
                  <TerminerEditionButton />
                </div>
              )}
            </EditionPanel>
          </div>
        )}
      </section>

      <div className="mt-8 grid grid-cols-1 gap-6 lg:grid-cols-[1fr_280px]">
        <div>
          {/* Avancement de la réception : vendeurs venus et répartition des
              articles, pour savoir combien sont réellement présents en
              salle quand certains vendeurs ne sont pas venus. */}
          {edition && (
        <section className="mb-8">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-medium">Avancement de la réception</h2>
            <Link href="/gestion/dashboard/absents" className="text-sm text-zinc-500 hover:underline">
              Vendeurs non venus →
            </Link>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-md border border-zinc-200 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Vendeurs venus</p>
              <p className="mt-1 text-2xl font-semibold">
                {nbVendeursVenus} / {nbTotalVendeurs}
              </p>
            </div>
            <div className="rounded-md border border-zinc-200 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Articles en salle</p>
              <p className="mt-1 text-2xl font-semibold text-emerald-700">{nbArticlesValides}</p>
            </div>
            <div className="rounded-md border border-zinc-200 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">En attente</p>
              <p className="mt-1 text-2xl font-semibold text-amber-700">{nbArticlesEnAttente}</p>
            </div>
            <div className="rounded-md border border-zinc-200 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Refusés</p>
              <p className="mt-1 text-2xl font-semibold text-red-700">{nbArticlesRefuses}</p>
            </div>
            <div className="rounded-md border border-zinc-200 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Total articles</p>
              <p className="mt-1 text-2xl font-semibold">{nbArticlesTotal}</p>
            </div>
          </div>
        </section>
      )}

          {/* Stats globales */}
          {edition && (
        <section>
          <div className="grid grid-cols-3 gap-3">
            <div className="rounded-md border border-zinc-200 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Encaissé</p>
              <p className="mt-1 text-2xl font-semibold">{formaterMontant(totalEncaisse)}</p>
            </div>
            <div className="rounded-md border border-zinc-200 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Dû aux vendeurs</p>
              <p className="mt-1 text-2xl font-semibold">{formaterMontant(totalDuVendeurs)}</p>
            </div>
            <div className="rounded-md border border-zinc-200 p-4">
              <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Bénéfice</p>
              <p className="mt-1 text-2xl font-semibold text-emerald-700">{formaterMontant(benefice)}</p>
            </div>
          </div>
        </section>
      )}

      {/* Caisses : grandes tuiles ventes/cash/vidage/historique */}
      {edition && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Caisses</h2>
          <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
            {postesActifs.map((p) => {
              const ventes = Number(p.total_ventes);
              const vidages = Number(p.total_vidages);
              const fondInitial = p.fond_initial != null ? Number(p.fond_initial) : null;
              const cashEnCaisse = fondInitial != null ? arrondiCentimes(fondInitial + ventes - vidages) : null;
              const enAlerte = cashEnCaisse != null && cashEnCaisse > SEUIL_ALERTE_CAISSE;
              const connecte = Boolean(p.connecte);
              // Connectée en dehors de la phase "Caisse" = un bénévole qui
              // prépare/s'entraîne (voir resoudreCode) — pas une vraie vente en
              // cours, distingué visuellement (ambre) pour ne pas confondre
              // avec une caisse réellement ouverte au public (vert).
              const preparation = connecte && edition.phase !== "caisse";
              const ouverte = connecte && !preparation;

              const tuileClasses = enAlerte
                ? "caisse-alerte rounded-lg border border-red-600 p-4 text-white"
                : preparation
                  ? "rounded-lg border border-amber-300 bg-amber-50 p-4"
                  : ouverte
                    ? "rounded-lg border border-emerald-300 bg-emerald-50 p-4"
                    : "rounded-lg border border-zinc-200 bg-white p-4";

              return (
                <div key={p.poste_id} className={tuileClasses}>
                  <div className="flex items-center justify-between">
                    <span className={`text-lg font-semibold ${enAlerte ? "text-white" : ""}`}>Caisse {p.numero}</span>
                    <Link
                      href={`/gestion/dashboard/historique/${p.numero}`}
                      className={`text-sm hover:underline ${enAlerte ? "text-white" : "text-zinc-500"}`}
                    >
                      Historique →
                    </Link>
                  </div>
                  <p
                    className={`mt-1 text-xs font-medium uppercase tracking-wide ${
                      enAlerte ? "text-white" : preparation ? "text-amber-700" : ouverte ? "text-emerald-700" : "text-zinc-400"
                    }`}
                  >
                    {preparation ? "Connectée (préparation)" : ouverte ? "Ouverte" : "Fermée"}
                  </p>
                  {p.caisse_id ? (
                    <>
                      <p className={`mt-2 text-sm ${enAlerte ? "text-white" : "text-zinc-600"}`}>
                        Ventes : {formaterMontant(ventes)} · Cash en caisse :{" "}
                        <span className="font-mono">{cashEnCaisse != null ? formaterMontant(cashEnCaisse) : "—"}</span>
                      </p>
                      <p className={`text-xs ${enAlerte ? "text-white/80" : "text-zinc-400"}`}>
                        (fonds {fondInitial != null ? formaterMontant(fondInitial) : "—"} − vidages {formaterMontant(vidages)})
                      </p>
                      <div className="mt-2">
                        <VidageForm caisseId={p.caisse_id} nbArticlesVendus={Number(p.nb_articles_vendus)} />
                      </div>
                      {ventes === 0 && vidages === 0 && (
                        <ClotureCaisseVideButton caisseId={p.caisse_id} numero={p.numero} />
                      )}
                    </>
                  ) : (
                    <p className="mt-2 text-sm text-zinc-400">Pas encore de caisse pour cette édition.</p>
                  )}
                </div>
              );
            })}
          </div>

          {postesClotures.length > 0 && (
            <div className="mt-6">
              <h3 className="text-sm font-medium text-zinc-500">Caisses clôturées</h3>
              <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                {postesClotures.map((p) => {
                  const theorique = arrondiCentimes(Number(p.total_ventes) - Number(p.total_vidages));
                  const compte = p.montant_cloture != null ? Number(p.montant_cloture) : null;
                  const ecart = compte != null ? arrondiCentimes(compte - theorique) : null;
                  return (
                    <div key={p.poste_id} className="rounded-lg border border-zinc-200 bg-zinc-50 p-3 opacity-70">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">Caisse {p.numero}</span>
                        <Link
                          href={`/gestion/dashboard/historique/${p.numero}`}
                          className="text-xs text-zinc-500 hover:underline"
                        >
                          Historique →
                        </Link>
                      </div>
                      <p className="mt-1 text-xs text-zinc-400">Clôturée</p>
                      <p className="mt-1 text-xs text-zinc-600">
                        Théorique : {formaterMontant(theorique)} · Compté : {compte != null ? formaterMontant(compte) : "—"}
                      </p>
                      {ecart != null && ecart !== 0 && (
                        <p className="text-xs font-medium text-red-600">
                          Écart : {ecart > 0 ? "+" : ""}
                          {formaterMontant(ecart)}
                        </p>
                      )}
                      {p.caisse_id && (
                        <div className="mt-2">
                          <ReouvrirCaisseButton caisseId={p.caisse_id} numero={p.numero} />
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Poste SàV (service après-vente) : remboursements + quittances par
          recherche, à part de la grille des caisses de vente, car ses
          chiffres (argent qui SORT plutôt qu'entre) n'ont pas le même sens —
          voir theoriqueCaisseRemboursement. */}
      {edition && posteRemboursement && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Poste SàV</h2>
          <div className="mt-3 max-w-xs rounded-lg border border-zinc-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-lg font-semibold">SàV</span>
              {posteRemboursement.caisse_id && Boolean(posteRemboursement.cloturee) && (
                <ReouvrirCaisseButton
                  caisseId={posteRemboursement.caisse_id}
                  numero={posteRemboursement.numero}
                />
              )}
            </div>
            {(() => {
              const connecte = Boolean(posteRemboursement.connecte);
              // Le SàV est légitimement utilisé en phase "caisse" ou
              // "post_vente" — connecté en dehors de ces deux-là, c'est de la
              // préparation (voir resoudreCode), pas un vrai service en cours.
              const preparation = connecte && edition.phase !== "caisse" && edition.phase !== "post_vente";
              const ouvert = connecte && !preparation;
              return (
                <p
                  className={`mt-1 text-xs font-medium uppercase tracking-wide ${
                    posteRemboursement.cloturee
                      ? "text-zinc-400"
                      : preparation
                        ? "text-amber-700"
                        : ouvert
                          ? "text-emerald-700"
                          : "text-zinc-400"
                  }`}
                >
                  {posteRemboursement.cloturee
                    ? "Clôturé"
                    : preparation
                      ? "Connecté (préparation)"
                      : ouvert
                        ? "Ouvert"
                        : "Fermé"}
                </p>
              );
            })()}
            {posteRemboursement.caisse_id ? (
              <>
                <p className="mt-2 text-sm text-zinc-600">
                  {remboursementsTotal ? Number(remboursementsTotal.nb) : 0} article(s) remboursé(s) —{" "}
                  {formaterMontant(remboursementsTotal ? Number(remboursementsTotal.total) : 0)}
                </p>
                {!posteRemboursement.cloturee && (
                  <div className="mt-2">
                    <VidageForm
                      caisseId={posteRemboursement.caisse_id}
                      nbArticlesVendus={Number(posteRemboursement.nb_articles_vendus)}
                    />
                  </div>
                )}
              </>
            ) : (
              <p className="mt-2 text-sm text-zinc-400">Pas encore de caisse pour cette édition.</p>
            )}
          </div>
        </section>
      )}

      {/* Le contrôle manuel du verrouillage (VerrouillageSiteButton, 3 modes
          — voir siteTrocOuvert) est masqué ici : c'était pour les tests, le
          mode reste "auto" en pratique (verrouillé sans édition active,
          déverrouillé avec, sans y penser). Le composant et la colonne
          mode_verrouillage existent toujours tels quels — il suffit de
          réafficher <VerrouillageSiteButton .../> ci-dessous pour le
          remettre. La date d'ouverture reste éditable ici (utilisée pour le
          compte à rebours). */}
      {parametres && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Date d&apos;ouverture</h2>
          <div className="mt-3 rounded-md border border-zinc-200 p-4">
            <DateOuvertureEditor
              valeurInitiale={parametres.date_ouverture_troc}
              onSave={modifierDateOuverture}
            />
            <p className="mt-1 text-xs text-zinc-500">
              Affiche un compte à rebours sur l&apos;écran de verrouillage et la page d&apos;accueil.
              Laissez vide pour ne rien afficher.
            </p>
          </div>
        </section>
      )}

      {/* Gel des modifications de liste, indépendant de la phase — pour
          figer les listes le temps de les imprimer avant l'accueil, sans
          empêcher un vendeur retardataire de s'inscrire (voir
          modificationsBloquees dans src/lib/gestion.ts et migration 0026).
          Les nouvelles soumissions (/vendeur/nouveau) ne sont jamais
          concernées. */}
      {parametres && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Gel des listes vendeurs</h2>
          <div className="mt-3 rounded-md border border-zinc-200 p-4">
            <ModificationsBloqueesButton bloquees={Boolean(parametres.modifications_bloquees)} />
          </div>
        </section>
      )}

      {/* Ferme les NOUVELLES inscriptions (/vendeur/nouveau), indépendamment
          de la phase — pour fixer une heure limite de dépôt sans attendre
          la phase "caisse" (voir inscriptionsFermees dans src/lib/gestion.ts
          et migration 0042). Les listes déjà soumises ne sont jamais
          concernées (voir le gel ci-dessus pour ça). */}
      {parametres && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Inscriptions en ligne</h2>
          <div className="mt-3 rounded-md border border-zinc-200 p-4">
            <InscriptionsFermeesButton fermees={Boolean(parametres.inscriptions_fermees)} />
          </div>
        </section>
      )}

      {/* Affiché sur /vendeur/nouveau à la place du formulaire dès que la
          phase de l'édition active passe en caisse (voir migration 0025) —
          le dépôt en ligne reste actif pendant le dépôt ET la réception.
          Texte libre pour ne jamais avoir besoin de retoucher le code
          quand la date/l'heure de vente change chaque année. */}
      {parametres && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Message « dépôt terminé »</h2>
          <div className="mt-3 rounded-md border border-zinc-200 p-4">
            <MessageEditor
              valeurInitiale={parametres.message_depot_termine ?? ""}
              onSave={modifierMessageDepotTermine}
            />
            <p className="mt-1 text-xs text-zinc-500">
              Remplace le formulaire « Déposer ma liste » dès que la phase passe en caisse (le dépôt en
              ligne reste actif pendant le dépôt et la réception).
            </p>
          </div>
        </section>
      )}

      {/* Affiché à la place de TOUT le reste de la page d'accueil publique
          (plus de lien "Comment ça marche", plus de login bénévole — voir
          SiteHeader) dès que la phase passe en post-vente — mais seulement
          si ce champ est rempli : vide, la page garde son affichage
          habituel même en post-vente (message_depot_termine). */}
      {parametres && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Message de fin de troc (post-vente)</h2>
          <div className="mt-3 rounded-md border border-zinc-200 p-4">
            <MessageEditor
              valeurInitiale={parametres.message_fin_troc ?? ""}
              onSave={modifierMessageFinTroc}
            />
            <p className="mt-1 text-xs text-zinc-500">
              Dès que ce champ est rempli ET que la phase passe en post-vente, la page d&apos;accueil
              n&apos;affiche plus que le logo, le titre et ce texte — laissez vide pour garder
              l&apos;affichage habituel.
            </p>
          </div>
        </section>
      )}

      {/* Rappelée dans l'email envoyé par l'accueil à la réception d'une
          liste (voir marquerControlee) — un seul réglage pour toute
          l'édition, pas par vendeur. */}
      {parametres && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Récupération des invendus</h2>
          <div className="mt-3 rounded-md border border-zinc-200 p-4">
            <DateOuvertureEditor
              label="Date de récupération"
              valeurInitiale={parametres.date_recuperation_invendus}
              onSave={modifierDateRecuperation}
            />
            <p className="mt-1 text-xs text-zinc-500">
              Rappelée aux vendeurs dans l&apos;email envoyé quand l&apos;accueil marque leur liste comme
              contrôlée. Laissez vide si elle n&apos;est pas encore fixée.
            </p>
          </div>
        </section>
      )}

      {/* Codes d'accès */}
      <section className="mt-8">
        <h2 className="text-lg font-medium">Codes d&apos;accès</h2>
        <div className="mt-3 space-y-2 rounded-md border border-zinc-200 p-4">
          {edition &&
            postesAvecLiens.map((p) => (
              <div key={p.poste_id} className="flex items-center gap-2">
                <div className="flex-1">
                  <CodeEditor
                    label={p.type === "remboursement" ? "SàV" : `Caisse ${p.numero}`}
                    valeurInitiale={p.code_acces}
                    onSave={modifierCodeCaisse.bind(null, p.poste_id)}
                  />
                </div>
                {p.lienAcces && p.qrAcces && (
                  <LienAccesButton
                    label={p.type === "remboursement" ? "SàV" : `Caisse ${p.numero}`}
                    lien={p.lienAcces}
                    qrDataUrl={p.qrAcces}
                  />
                )}
              </div>
            ))}
          {parametres && (
            <div className="flex items-center gap-2">
              <div className="flex-1">
                <CodeEditor label="Accueil" valeurInitiale={parametres.code_accueil} onSave={modifierCodeAccueil} />
              </div>
              {accueilLien && accueilQr && <LienAccesButton label="Accueil" lien={accueilLien} qrDataUrl={accueilQr} />}
            </div>
          )}
          {parametres && (
            <CodeEditor label="Dashboard" valeurInitiale={parametres.code_dashboard} onSave={modifierCodeDashboard} />
          )}
          {!edition && (
            <p className="text-xs text-zinc-400">
              Les codes des caisses n&apos;apparaissent qu&apos;une fois une édition active.
            </p>
          )}
        </div>
      </section>

      {/* Impression des tickets papier : file d'attente lue par print-agent
          (programme externe à ce dépôt, jamais déployé avec le site) — voir
          migration 0024 et src/lib/print-agent-auth.ts. Le code ci-dessous
          n'est jamais tapé par quelqu'un, juste copié une fois dans la
          config du programme. */}
      {parametres && (
        <section className="mt-8">
          <h2 className="text-lg font-medium">Impression des tickets (print-agent)</h2>
          <div className="mt-3 space-y-3 rounded-md border border-zinc-200 p-4">
            <CodeEditor
              label="Code print-agent"
              valeurInitiale={parametres.code_impression}
              onSave={modifierCodeImpression}
            />
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-zinc-600">
              <span>Programme à installer sur le(s) PC branché(s) aux imprimantes :</span>
              <a href="/print-agent/print-agent.exe" download className="text-blue-600 hover:underline">
                print-agent.exe
              </a>
              <a href="/print-agent/config.example.json" download className="text-blue-600 hover:underline">
                modèle config.json
              </a>
            </p>
            {etiquettesImpression && (
              <div className="flex items-center justify-between gap-3">
                <p className="text-sm text-zinc-600">
                  {Number(etiquettesImpression.en_attente)} ticket
                  {Number(etiquettesImpression.en_attente) > 1 ? "s" : ""} en attente d&apos;impression
                  {Number(etiquettesImpression.echec) > 0 && (
                    <>
                      {" "}
                      · <RelancerEchecsButton nb={Number(etiquettesImpression.echec)} />
                    </>
                  )}
                  .
                </p>
                {Number(etiquettesImpression.en_attente) > 0 && (
                  <PurgerFileAttenteButton nb={Number(etiquettesImpression.en_attente)} />
                )}
              </div>
            )}
            {etiquettesArticlesImpression && (
              <div className="flex items-center justify-between gap-3 border-t border-zinc-100 pt-3">
                <p className="text-sm text-zinc-600">
                  {Number(etiquettesArticlesImpression.en_attente)} feuille
                  {Number(etiquettesArticlesImpression.en_attente) > 1 ? "s" : ""} d&apos;étiquettes en
                  attente d&apos;impression
                  {Number(etiquettesArticlesImpression.echec) > 0 && (
                    <>
                      {" "}
                      · <RelancerEtiquettesEchecsButton nb={Number(etiquettesArticlesImpression.echec)} />
                    </>
                  )}
                  .
                </p>
                {Number(etiquettesArticlesImpression.en_attente) > 0 && (
                  <PurgerEtiquettesFileAttenteButton nb={Number(etiquettesArticlesImpression.en_attente)} />
                )}
              </div>
            )}
          </div>
        </section>
      )}

      {/* Sauvegarde : instantané complet à garder de côté en cas de pépin */}
      <section className="mt-8">
        <h2 className="text-lg font-medium">Sauvegarde</h2>
        <p className="mt-1 text-sm text-zinc-600">
          Télécharge un instantané complet de la base (toutes les données, pas seulement l&apos;édition
          en cours), à faire régulièrement pendant la vente pour avoir un secours en cas de problème.
        </p>
        {parametres &&
          (() => {
            const { texte, ancienne } = texteDerniereSauvegarde(parametres.derniere_sauvegarde_le);
            const alerte = ancienne && edition?.phase === "caisse";
            return (
              <p className={`mt-2 text-sm ${alerte ? "font-medium text-amber-700" : "text-zinc-500"}`}>
                Dernière sauvegarde : {texte}
                {alerte && " — pensez à en refaire une pendant la vente."}
              </p>
            );
          })()}
        <div className="mt-3">
          <SauvegardeButton />
        </div>
      </section>

        </div>

        {/* Sidebar : demandes de connexion + caisses connectées */}
        <div className="space-y-6">
          {edition && demandes.length > 0 && (
            <section>
              <h2 className="text-lg font-medium">Demandes de connexion</h2>
              <ul className="mt-3 space-y-2">
                {demandes.map((p) => (
                  <li
                    key={p.poste_id}
                    className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3"
                  >
                    <p className="text-sm font-medium">
                      {p.type === "remboursement" ? "SàV" : `Caisse ${p.numero}`} veut se connecter
                    </p>
                    <div className="mt-2 flex gap-2">
                      <form action={validerConnexionCaisse.bind(null, p.poste_id)}>
                        <button
                          type="submit"
                          className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-800"
                        >
                          Valider
                        </button>
                      </form>
                      <form action={refuserConnexionCaisse.bind(null, p.poste_id)}>
                        <button
                          type="submit"
                          className="rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:border-zinc-400"
                        >
                          Refuser
                        </button>
                      </form>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {edition && connectees.length > 0 && (
            <section>
              <h2 className="text-lg font-medium">Caisses connectées</h2>
              <ul className="mt-3 space-y-2">
                {connectees.map((p) => (
                  <li key={p.poste_id} className="rounded-md border border-zinc-200 px-4 py-3">
                    <p className="text-sm font-medium">
                      {p.type === "remboursement" ? "SàV" : `Caisse ${p.numero}`}
                    </p>
                    <form action={deconnecterCaisse.bind(null, p.poste_id)}>
                      <button
                        type="submit"
                        className="mt-2 rounded-md border border-zinc-300 px-3 py-1.5 text-sm hover:border-red-400 hover:text-red-600"
                      >
                        Déconnecter
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </main>
    </RefreshPauseProvider>
  );
}
