import base64
import json
import unittest

from pydantic import ValidationError

from controller import pbm
from controller.data import Request

P4 = b"P4\n8 2\n\xff\x00"


def parse(d: dict) -> Request:
    return Request.model_validate_json(json.dumps(d))


def error(d: dict) -> str:
    try:
        parse(d)
    except ValidationError as e:
        return "; ".join(f"{'.'.join(map(str, x['loc']))}: {x['msg']}" for x in e.errors())
    return ""


def layout(*elements: dict) -> dict:
    return {"type": "LAYOUT", "config": {"elements": list(elements)}}


def screens(*screen: dict, **extra) -> dict:
    return {"set_screens": {"screens": list(screen), **extra}}


class PbmTest(unittest.TestCase):
    def test_accepts_what_the_driver_accepts(self):
        self.assertEqual(pbm.check(P4), (8, 2))
        self.assertEqual(pbm.check(b"P1\n# comment\n3 2\n101\n0 1 0\n"), (3, 2))
        self.assertEqual(pbm.check(b"P4 8 1 \xff"), (8, 1))

    def test_rejects_what_it_rejects(self):
        for bad in [b"", b"P6\n1 1\n", b"GIF89a", b"P4\n0 5\n", b"P4\n99999 99999\n\x00",
                    b"P4\n8 8\n", b"P4\n8 2\n\xff", b"P4\n3", b"P1\n2 1\n1 2\n", b"P1\n2 2\n1 1 1\n", b"P4\n8 1\xff"]:
            with self.assertRaises(pbm.PbmError, msg=bad):
                pbm.check(bad)


class ModelsTest(unittest.TestCase):
    def test_text_config_still_works(self):
        req = parse({"set_config": {"type": "TEXT", "config": {"text": "hi", "max_size": 20}}})
        self.assertEqual(req.set_config.model_dump_json(exclude_none=True),
                         '{"type":"TEXT","config":{"text":"hi","max_size":20}}')

    def test_screens(self):
        req = parse(screens(
            {"name": "a", **layout({"type": "text", "text": "hi"}), "duration": 20},
            {**layout({"type": "rect"}), "disabled": True},
            {"type": "TEXT", "config": {"text": "x"}},
            duration=30,
        ))
        assert req.set_screens
        self.assertEqual([s.disabled for s in req.set_screens.screens], [None, True, None])
        self.assertEqual(req.set_screens.duration, 30)
        # Round trips (that's how it is stored).
        again = Request.model_validate_json(json.dumps({"set_screens": json.loads(req.set_screens.model_dump_json(exclude_none=True))}))
        self.assertEqual(again, req)

    def test_screen_problems(self):
        text = layout({"type": "text", "text": "x"})
        for bad, expect in [
            (screens(), "at least 1 item"),
            (screens({**text, "duration": 3}), "greater than or equal to 10"),
            (screens({**text, "disabled": "yes"}), "disabled"),
            (screens({**text, "name": "x" * 41}), "name"),
            (screens(*[text] * 17), "at most 16"),
            (screens({"type": "LAYOUT", "config": {"text": "no"}}), "elements"),
            ({"set_screens": {"screens": [text]}, "ping": {}}, "exactly one request"),
        ]:
            self.assertIn(expect, error(bad))

    def test_sources(self):
        good = layout(
            {"type": "text", "source": {"url": "https://h:8080/t?x=1", "key": "tok_en-1.2", "refresh": 30}},
            {"type": "text", "text": "{time}", "source": {"url": "http://10.0.0.5/t"}},
            {"type": "image", "source": {"url": "http://10.0.0.5/c.pbm"}},
            {"type": "image", "asset": "logo.pbm", "source": {"url": "http://10.0.0.5/c.pbm"}},
            {"type": "text", "source": {"url": "https://nas.lan/t", "insecure": True}},
        )
        parse(screens(good))

        def bad(source: dict, kind: str = "text", **extra) -> str:
            return error(screens(layout({"type": kind, "source": source, **extra})))

        self.assertIn("http:// or https://", bad({"url": "ftp://h/x"}))
        self.assertIn("http:// or https://", bad({"url": "https:///nohost"}))
        self.assertIn("not in the url", bad({"url": "https://u:p@h/x"}))
        self.assertIn("whitespace", bad({"url": "https://h/a b"}))
        self.assertIn("whitespace", bad({"url": "https://h/a\r\nHost: x"}))
        self.assertIn("pattern", bad({"url": "https://h/x", "key": "a b"}))
        self.assertIn("pattern", bad({"url": "https://h/x", "key": "a\r\nX-Evil: 1"}))
        self.assertIn("greater than or equal to 10", bad({"url": "https://h/x", "refresh": 1}))
        self.assertIn("Extra inputs", bad({"url": "https://h/x", "token": "x"}))
        self.assertIn("valid boolean", bad({"url": "https://h/x", "insecure": "yes"}))
        self.assertIn("url", bad({}))
        # Text needs text or a source; an image needs pbm, asset or a source, and not both of the first two.
        self.assertIn("text needs", error(screens(layout({"type": "text"}))))
        self.assertIn("exactly one", error(screens(layout({"type": "image"}))))
        both = layout({"type": "image", "asset": "logo.pbm", "pbm": base64.b64encode(P4).decode(), "source": {"url": "http://h/x"}})
        self.assertIn("at most one", error(screens(both)))
        # Rects and lines have no content to fetch.
        self.assertIn("Extra inputs", error(screens(layout({"type": "rect", "source": {"url": "http://h/x"}}))))

    def test_inline_pbm_is_checked(self):
        ok = layout({"type": "image", "pbm": base64.b64encode(P4).decode()})
        parse(screens(ok))
        for raw in (b"P4\n8 8\n", b"GIF89a"):
            bad = layout({"type": "image", "pbm": base64.b64encode(raw).decode()})
            self.assertIn("pbm", error(screens(bad)))

    def test_too_many_sources(self):
        el = {"type": "text", "source": {"url": "http://h/x"}}
        many = [layout(*[el] * 20), layout(*[el] * 13)]
        self.assertIn("more than 32", error(screens(*many)))
        parse(screens(layout(*[el] * 20), layout(*[el] * 12)))


if __name__ == "__main__":
    unittest.main()
