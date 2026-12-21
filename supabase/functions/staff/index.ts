// Cria contas de funcionários e altera palavras-passe. Precisa da chave de servidor, que só
// existe no ambiente da função. As permissões são validadas na base de dados a partir do JWT.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const secret = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ??
  JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}").default;
const admin = createClient(Deno.env.get("SUPABASE_URL")!, secret, { auth: { persistSession: false, autoRefreshToken: false } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply(405, { error: "Método não suportado." });
  try {
    const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer /i, "");
    const { data: { user } } = await admin.auth.getUser(token);
    if (!user) return reply(401, { error: "Sessão inválida." });

    const { action, name, role, password, employee_id } = await req.json();
    if (typeof password !== "string" || password.length < 6 || password.length > 72) {
      return reply(400, { error: "A palavra-passe deve ter entre 6 e 72 caracteres." });
    }

    if (action === "create") {
      if (typeof name !== "string" || !name.trim() || name.trim().length > 60 || !["ADM2", "ADM3"].includes(role)) {
        return reply(400, { error: "Nome ou perfil inválido." });
      }
      const check = await admin.rpc("service_staff_check", { p_actor: user.id });
      if (check.error) return reply(403, { error: check.error.message });
      const email = `staff-${crypto.randomUUID()}@pennypos.invalid`;
      const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
      if (created.error) return reply(400, { error: created.error.message });
      const added = await admin.rpc("service_staff_add", {
        p_actor: user.id, p_user: created.data.user.id, p_email: email, p_name: name, p_role: role,
      });
      if (added.error) {
        await admin.auth.admin.deleteUser(created.data.user.id); // não deixa contas órfãs
        return reply(400, { error: added.error.message });
      }
      return reply(200, { id: added.data });
    }

    if (action === "password") {
      if (typeof employee_id !== "string") return reply(400, { error: "Funcionário inválido." });
      const target = await admin.rpc("service_staff_check", { p_actor: user.id, p_employee: employee_id });
      if (target.error) return reply(403, { error: target.error.message });
      const updated = await admin.auth.admin.updateUserById(target.data, { password });
      if (updated.error) return reply(400, { error: updated.error.message });
      await admin.rpc("service_staff_password_changed", { p_actor: user.id, p_employee: employee_id });
      return reply(200, { ok: true });
    }
    return reply(400, { error: "Ação desconhecida." });
  } catch (e) {
    console.error(e);
    return reply(500, { error: "Erro interno." });
  }
});
