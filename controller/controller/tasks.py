

import asyncio
import traceback
from asyncio import Task
from collections.abc import Callable, Coroutine
from typing import Any


class Tasks:
    _tasks: set[Task]
    def __init__(self) -> None:
        self._tasks = set()

    def run(self, coro: Coroutine[Any, Any, None], on_error: Callable[[BaseException], None] | None = None) -> None:
        task = asyncio.get_running_loop().create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._done)
        if on_error:
            task.add_done_callback(lambda t: self._check_err(t, on_error))

    def _check_err(self, task: asyncio.Task[None], cb: Callable[[BaseException], None]) -> None:
        if not task.cancelled() and (e := task.exception()) is not None:
            cb(e)

    def _done(self, task: asyncio.Task[None]) -> None:
        self._tasks.discard(task)
        if not task.cancelled() and (e := task.exception()) is not None:
            print(f"task error: {e}")
            try:
                raise e
            except:  # noqa: E722
                traceback.print_exc()
