import { BossWorldMap } from "./BossWorldMap.tsx";
import { ScoutPanel } from "./ScoutPanel.tsx";
import { readSavedToken, saveToken, clearSavedToken } from "./session.ts";
import { useEffect, useRef, useState } from "react";
import type { Boss, Kill } from "./domain/model.ts";
import { respawnWindow } from "./domain/rules.ts";
type Clan = { id: string; name: string; capabilities: string[] };
type Server = { id: string; name: string };
type ApiKill = {
  id: string;
  clan_id: string;
  server_id: string;
  boss_id: number;
  killed_at: string;
  recorded_at: string;
  author_id: string;
  version: number;
  voided_at: string | null;
};
type ApiBoss = {
  id: number;
  name: string;
  level: number;
  location: string;
  source_url: string;
  verified_at: string;
  min_minutes: number | null;
  max_minutes: number | null;
  spawns: Boss["spawns"];
  drops: Boss["drops"];
};
type ApiObservation = {
  id: string;
  boss_id: number;
  observed_at: string;
  result: "alive" | "not_found" | "failed";
  owner_clan_id: string | null;
};
const fmt = (value: string | number) => new Date(value).toLocaleString("ru-RU");
const inputTime = (value = Date.now()) =>
  new Date(value - new Date(value).getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
export function LiveWorkspace({ onExit }: { onExit: () => void }) {
  const [entry, setEntry] = useState(""),
    [token, setToken] = useState(""),
    [restoring, setRestoring] = useState(true),
    [connected, setConnected] = useState(false),
    [accessMode, setAccessMode] = useState<"open" | "key">("key"),
    [operator, setOperator] = useState(false),
    [clans, setClans] = useState<Clan[]>([]),
    [clanId, setClanId] = useState("");
  const [servers, setServers] = useState<Server[]>([]);
  const [serverId, setServerId] = useState("gamma");
  const selectedServer = servers.find(server => server.id === serverId);
  const [bosses, setBosses] = useState<ApiBoss[]>([]),
    [kills, setKills] = useState<ApiKill[]>([]),
    [observations, setObservations] = useState<ApiObservation[]>([]);
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const selectedClan = clans.find((c) => c.id === clanId);
  const canRecord = selectedClan?.capabilities.includes("record_kill");
  const mapObservations = Object.fromEntries(bosses.flatMap(b => {
    const recent = observations.find(o=>o.boss_id===b.id && o.result!=='failed' && Date.now()-Date.parse(o.observed_at)<900_000);
    return recent ? [[b.id,{result:recent.result as 'alive'|'not_found',observedAt:recent.observed_at,source:recent.owner_clan_id?'Бот клана':'Разведка сервиса'}]] : [];
  }));
  const mapWindows = Object.fromEntries(bosses.flatMap(b => {
    const event = kills.find(k=>k.boss_id===b.id&&!k.voided_at);
    const domainBoss: Boss = {id:b.id,name:b.name,level:b.level,location:b.location,respawnMinMinutes:b.min_minutes,respawnMaxMinutes:b.max_minutes,spawns:b.spawns,drops:b.drops,sourceUrl:b.source_url,verifiedAt:b.verified_at};
    const domainKill: Kill | undefined = event ? {id:event.id,clanId:event.clan_id,serverId:event.server_id,bossId:event.boss_id,killedAt:event.killed_at,recordedAt:event.recorded_at,authorId:event.author_id,version:event.version} : undefined;
    const window = respawnWindow(domainBoss,domainKill,Date.now());
    return window ? [[b.id,{start:window.start,end:window.end,lastKill:event?.killed_at??null}]] : [];
  }));
  async function request<T>(
    path: string,
    credential: string,
    options: RequestInit = {},
    signal?: AbortSignal,
  ): Promise<T> {
    const response = await fetch(path, {
      ...options,
      signal,
      headers: {
        "content-type": "application/json",
        ...(credential ? { authorization: `Bearer ${credential}` } : {}),
      },
    });
    if (!response.ok)
      throw Error(
        response.status === 401
          ? "Сессия истекла или ключ недействителен."
          : response.status === 403
            ? "Доступ к клану или подписка недействительны."
            : response.status === 409
              ? "Запись уже изменена. Обновите данные."
              : `Не удалось выполнить запрос (${response.status}).`,
      );
    return response.json() as Promise<T>;
  }
  async function login(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const result = await request<{ clans: Clan[]; operator: boolean }>("/api/me", entry);
      setClans(result.clans);
      setOperator(result.operator === true);
      setClanId(result.clans[0]?.id ?? "");
      setToken(entry);
      setConnected(true);
      saveToken(entry);
      setEntry("");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    async function restore() {
      try {
        const modeResponse = await fetch("/api/access-mode", { signal: controller.signal });
        if (!modeResponse.ok) throw Error("Не удалось получить режим доступа.");
        const modeData = await modeResponse.json() as { mode: "open" | "key" };
        if (modeData.mode !== "open" && modeData.mode !== "key") throw Error("Неизвестный режим доступа.");
        if (controller.signal.aborted) return;
        setAccessMode(modeData.mode);

        const saved = readSavedToken();
        let credential = saved;
        let result: { clans: Clan[]; operator: boolean };
        if (saved) {
          try {
            result = await request("/api/me", saved, {}, controller.signal);
          } catch (error) {
            if (controller.signal.aborted) return;
            clearSavedToken();
            credential = "";
            if (modeData.mode !== "open") {
              setError("Срок действия ключа истёк или он недействителен. Введите новый ключ.");
              return;
            }
            result = await request("/api/me", "", {}, controller.signal);
          }
        } else if (modeData.mode === "open") {
          result = await request("/api/me", "", {}, controller.signal);
        } else {
          return;
        }
        if (controller.signal.aborted) return;
        setClans(result.clans);
        setOperator(result.operator === true);
        setClanId(result.clans[0]?.id ?? "");
        setToken(credential);
        setConnected(true);
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(error instanceof Error ? error.message : "Не удалось подключиться к API.");
        }
      } finally {
        if (!controller.signal.aborted) setRestoring(false);
      }
    }
    void restore();
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!connected) return;
    const abort = new AbortController();
    request<{ items: Server[] }>("/api/servers", token, {}, abort.signal)
      .then(result => {
        if (abort.signal.aborted) return;
        setServers(result.items);
        setServerId(current =>
          result.items.some(server => server.id === current)
            ? current
            : result.items.find(server => server.id === "gamma")?.id ?? result.items[0]?.id ?? "gamma",
        );
      })
      .catch(error => {
        if (!abort.signal.aborted) setError(error instanceof Error ? error.message : "Не удалось загрузить список серверов.");
      });
    return () => abort.abort();
  }, [connected, token]);
  useEffect(() => {
    generation.current++;
    const current = generation.current;
    setBosses([]);
    setKills([]);
    setObservations([]);
    if (!connected || !clanId || !serverId) return;
    const abort = new AbortController();
    setBusy(true);
    setError("");
    const base = `/api/clans/${clanId}`;
    const scope = `?server=${encodeURIComponent(serverId)}`;
    Promise.all([
      request<{ items: ApiBoss[] }>(`${base}/catalog${scope}`, token, {}, abort.signal),
      request<{ items: ApiKill[] }>(`${base}/kills${scope}`, token, {}, abort.signal),
      request<{ items: ApiObservation[] }>(
        `${base}/observations${scope}`,
        token,
        {},
        abort.signal,
      ),
    ])
      .then(([catalog, history, intel]) => {
        if (current !== generation.current) return;
        setBosses(catalog.items);
        setKills(history.items);
        setObservations(intel.items);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (current === generation.current) setBusy(false);
      });
    return () => {
      abort.abort();
      generation.current++;
    };
  }, [connected, token, clanId, serverId, revision]);
  async function changeAccessMode() {
    const next = accessMode === "open" ? "key" : "open";
    setBusy(true);
    setError("");
    try {
      const result = await request<{ mode: "open" | "key" }>("/api/access-mode", token, {
        method: "POST",
        body: JSON.stringify({ mode: next }),
      });
      setAccessMode(result.mode);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function mutate(path: string, method: string, payload: unknown) {
    setBusy(true);
    setError("");
    try {
      await request(path, token, { method, body: JSON.stringify(payload) });
      setRevision((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const base = `/api/clans/${clanId}/kills`;
  return (
    <div className="live-workspace">
      <header>
        <div>
          <span className="eyebrow">LU4 RB · {(selectedServer?.name ?? serverId).toUpperCase()}</span>
          <h1>Разведка клана</h1>
        </div>
        <div className="live-header-actions">
          {operator && (
            <div className="access-mode-switch">
              <span>Доступ: {accessMode === "open" ? "без ключа" : "только по ключам"}</span>
              <button className="button" disabled={busy} onClick={() => void changeAccessMode()}>
                Включить {accessMode === "open" ? "доступ по ключам" : "доступ без ключа"}
              </button>
            </div>
          )}
          <button className="button" onClick={onExit}>
            Выйти из подключения
          </button>
        </div>
      </header>
      {connected && token && (
        <details>
          <summary>Аккаунты и персонажи разведки</summary>
          <ScoutPanel token={token} />
        </details>
      )}
      <div className="notice">
        {accessMode === "open" && !token
          ? "Открытый режим: все посетители работают в одном общем пространстве. Ручные отметки убийств и история видны всем и могут редактироваться всеми. Приватные кланы и управление оператором остаются за ключами."
          : "Ранний доступ: временный ключ сохраняется в этом браузере до выхода или очистки данных сайта. Карта и правила загружаются для выбранного сервера LU4. Расписание респауна рассчитывается только для боссов с известными правилами."}
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {restoring ? (
        <p className="muted">Проверяем режим доступа…</p>
      ) : !connected ? (
        accessMode === "key" ? (
          <form className="content-panel" onSubmit={login}>
            <h2>Подключение к рабочему пространству</h2>
            <label>
              Временный ключ доступа
              <input
                className="credential-input"
                type="password"
                autoComplete="off"
                required
                value={entry}
                onChange={(e) => setEntry(e.target.value)}
              />
            </label>
            <button className="button primary" disabled={busy}>
              {busy ? "Подключение…" : "Войти"}
            </button>
          </form>
        ) : (
          <div className="content-panel">
            Не удалось открыть публичное рабочее пространство. Обновите страницу.
          </div>
        )
      ) : (
        <>
          <section className="toolbar">
            <label>
              Сервер
              <select
                disabled={busy || !servers.length}
                value={serverId}
                onChange={(e) => setServerId(e.target.value)}
              >
                {servers.map(server => <option key={server.id} value={server.id}>{server.name}</option>)}
              </select>
            </label>
            <label>
              Клан
              <select
                disabled={busy}
                value={clanId}
                onChange={(e) => setClanId(e.target.value)}
              >
                {clans.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="button"
              disabled={busy || !clanId}
              onClick={() => setRevision((n) => n + 1)}
            >
              Обновить
            </button>
            <span className="muted">
              {busy ? "Загрузка…" : "Данные обновляются по запросу"}
            </span>
          </section>
          {!clans.length ? (
            <div className="content-panel">
              Нет доступных кланов с активной подпиской.
            </div>
          ) : (
            <>
              <BossWorldMap connected serverFamily={serverId === "gamma" ? "gamma" : "bwc"}
                respawnRules={Object.fromEntries(bosses.map(b => [b.id, {min:b.min_minutes,max:b.max_minutes}]))}
                onSaveRespawn={operator ? async (bossId,minMinutes,maxMinutes) => { await request(`/api/operator/bosses/${bossId}/respawn`,token,{method:"PATCH",body:JSON.stringify({serverId,minMinutes,maxMinutes})});setRevision(v=>v+1); } : undefined}
                lastKills={Object.fromEntries(kills.filter(k => !k.voided_at).map(k => [k.boss_id, k.killed_at]))}
                observations={mapObservations}
                windows={mapWindows}
                onRecordKill={canRecord ? async (bossId, killedAt) => {
                  await request(`/api/clans/${clanId}/kills`,token,{method:'POST',body:JSON.stringify({bossId,serverId,killedAt})});
                  setRevision(v=>v+1);
                } : undefined}
              />
              <section className="content-panel">
                <h2>История ручных отметок</h2>
                <p className="muted">
                  Показаны последние 200 записей. Исправления и отмены
                  сохраняются в аудите.
                </p>
                <div className="history">
                  {kills.map((k) => (
                    <KillRow
                      key={`${k.id}:${k.version}`}
                      kill={k}
                      name={
                        bosses.find((b) => b.id === k.boss_id)?.name ??
                        `РБ #${k.boss_id}`
                      }
                      writable={Boolean(canRecord) && !busy}
                      save={(value) =>
                        mutate(`${base}/${k.id}`, "PATCH", {
                          expectedVersion: k.version,
                          killedAt: value,
                        })
                      }
                      cancel={() =>
                        mutate(`${base}/${k.id}`, "DELETE", {
                          expectedVersion: k.version,
                        })
                      }
                    />
                  ))}
                </div>
              </section>
            </>
          )}
        </>
      )}
    </div>
  );
}
function KillRow({
  kill,
  name,
  writable,
  save,
  cancel,
}: {
  kill: ApiKill;
  name: string;
  writable: boolean;
  save: (date: string) => Promise<void>;
  cancel: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false),
    [date, setDate] = useState(inputTime(Date.parse(kill.killed_at))),
    [confirm, setConfirm] = useState(false);
  return (
    <div>
      <b>{name}</b>
      <span>{fmt(kill.killed_at)}</span>
      <small>{kill.voided_at ? "Отменена" : `Версия ${kill.version}`}</small>
      {writable && !kill.voided_at && (
        <>
          <button className="button" onClick={() => setEditing(!editing)}>
            Исправить
          </button>
          <button className="button" onClick={() => setConfirm(!confirm)}>
            Отменить отметку
          </button>
          {confirm && (
            <button className="button" onClick={() => void cancel()}>
              Подтвердить отмену
            </button>
          )}
          {editing && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void save(new Date(date).toISOString());
              }}
            >
              <input
                required
                type="datetime-local"
                max={inputTime()}
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
              <button className="button">Сохранить</button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
