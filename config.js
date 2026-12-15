/* Configurazione dell'account (Supabase).
 * Questi due valori sono pubblici: dicono solo all'app dove si trova il server.
 * I dati sono protetti dalle regole della tabella (ognuno vede solo i propri).
 * Finché sono vuoti, l'app funziona come prima, solo su questo dispositivo.
 */
window.ANIMETECA_CONFIG = {
  supabaseUrl: "https://neltgdazdgaocapgijbq.supabase.co",
  supabaseKey: "sb_publishable_JtKBPBTBgiz2VUnYqyuI9g_FUjTZ72I", // chiave pubblica (non segreta)
  // chiave pubblica delle notifiche: la dà la funzione "notifiche" (…/functions/v1/notifiche?key=1)
  vapidPublicKey: "BPyp_ZLNixQTBQ_7tk5feqV13Yajcte6zouMeuvYlPnGi9IIZIuZ4yPoR0hZkPazYJwEr_IFj35UunrUTSVb8xc",
};
