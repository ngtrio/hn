from __future__ import annotations

import httpx

from .config import CollectorConfig
from .models import InternalStateResponse


class IngestClient:
    def __init__(self, client: httpx.AsyncClient, config: CollectorConfig) -> None:
        self.client = client
        self.base_url = config.ingest_api_url.rstrip("/")
        self.headers = {
            "Authorization": f"Bearer {config.ingest_api_token}",
            "Content-Type": "application/json",
        }

    async def get_state(
        self,
        item_ids: list[str],
        budget_window_hours: int = 24,
    ) -> InternalStateResponse:
        params = {
            "ids": ",".join(item_ids),
            "budget_window_hours": str(budget_window_hours),
        }
        resp = await self.client.get(
            f"{self.base_url}/api/internal/state",
            params=params,
            headers=self.headers,
            timeout=20.0,
        )
        resp.raise_for_status()
        return InternalStateResponse.model_validate(resp.json())

    async def post_ingest(
        self,
        *,
        upsert_full: list[dict],
        refresh_comments: list[dict],
        update_metrics: list[dict],
    ) -> dict:
        payload = {
            "upsert_full": upsert_full,
            "refresh_comments": refresh_comments,
            "update_metrics": update_metrics,
        }
        resp = await self.client.post(
            f"{self.base_url}/api/internal/ingest",
            json=payload,
            headers=self.headers,
            timeout=30.0,
        )
        resp.raise_for_status()
        return resp.json()

    async def post_run(self, run_payload: dict) -> dict:
        resp = await self.client.post(
            f"{self.base_url}/api/internal/runs",
            json=run_payload,
            headers=self.headers,
            timeout=20.0,
        )
        resp.raise_for_status()
        return resp.json()
