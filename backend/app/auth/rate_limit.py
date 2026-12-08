"""Limite ai tentativi di login falliti (PR-11, audit D28).

Contatori in memoria, in ogni processo (worker uvicorn), con finestra scorrevole:
- coppia (IP, utente): al massimo ``login_max_failures_per_user`` login falliti nella finestra;
  la chiave include l'IP perché un attaccante non possa bloccare l'account di un altro utente
  da un altro dispositivo;
- IP: al massimo ``login_max_failures_per_ip`` login falliti nella finestra, su qualsiasi utente.
Un login riuscito azzera la coppia (IP, utente). I contatori si azzerano al riavvio e con più
worker il limite effettivo è moltiplicato per il numero di worker: è una difesa in profondità,
in LAN c'è anche il limite di nginx sull'endpoint di login.
"""
from __future__ import annotations

import time
from collections import deque
from typing import Callable, Deque, Dict, Optional

# Oltre questo numero di chiavi si scartano quelle scadute (e poi le più vecchie), così la
# memoria resta limitata anche sotto un attacco con molti IP o utenti diversi.
MAX_KEYS = 10_000


class LoginRateLimiter:
    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._failures: Dict[str, Deque[float]] = {}

    @staticmethod
    def _keys(ip: str, username: str) -> tuple:
        return f"ip:{ip}", f"user:{ip}:{username.strip().lower()}"

    def _recent(self, key: str, window: float, now: float) -> Deque[float]:
        q = self._failures.get(key)
        if q is None:
            return deque()
        while q and q[0] <= now - window:
            q.popleft()
        if not q:
            del self._failures[key]
        return q

    def retry_after(self, ip: str, username: str, max_user: int, max_ip: int, window: float) -> Optional[int]:
        """Secondi da attendere se uno dei due limiti è raggiunto, altrimenti None."""
        now = self._clock()
        wait = 0.0
        ip_key, user_key = self._keys(ip, username)
        for key, limit in ((ip_key, max_ip), (user_key, max_user)):
            q = self._recent(key, window, now)
            if limit > 0 and len(q) >= limit:
                wait = max(wait, q[len(q) - limit] + window - now)
        return max(1, int(wait + 0.999)) if wait > 0 else None

    def record_failure(self, ip: str, username: str) -> None:
        now = self._clock()
        if len(self._failures) >= MAX_KEYS:
            self._prune(now)
        for key in self._keys(ip, username):
            self._failures.setdefault(key, deque()).append(now)

    def reset_user(self, ip: str, username: str) -> None:
        self._failures.pop(self._keys(ip, username)[1], None)

    def clear(self) -> None:
        self._failures.clear()

    def _prune(self, now: float) -> None:
        # Prima le chiavi senza tentativi recenti (finestra massima ragionevole: un giorno),
        # poi, se servono, le più vecchie.
        for key in [k for k, q in self._failures.items() if not q or q[-1] <= now - 86_400]:
            del self._failures[key]
        if len(self._failures) >= MAX_KEYS:
            for key in sorted(self._failures, key=lambda k: self._failures[k][-1])[: len(self._failures) // 2]:
                del self._failures[key]


login_rate_limiter = LoginRateLimiter()
