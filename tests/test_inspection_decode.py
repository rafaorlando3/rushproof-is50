import unittest
from scripts.verify_inspection import decode


class DecodeContract(unittest.TestCase):
    def test_accepts_object_scalars(self):
        raw = (
            b'{"on":true,"n":null,"i":-9223372036854775809,'
            b'"a":[1,false],"o":{"k":"v"},"p":"\\uD800\\uDC00"}'
        )
        got = decode(raw, len(raw))
        self.assertIs(got["on"], True)
        self.assertIsNone(got["n"])
        self.assertIs(type(got["i"]), int)
        self.assertEqual(got["i"], -9223372036854775809)
        self.assertEqual(got["a"][0], 1)
        self.assertIs(got["a"][1], False)
        self.assertEqual(got["o"], {"k": "v"})
        self.assertEqual(got["p"], "\U00010000")

        braces = b'{"s":"' + (b"{" * 80) + b'"}'
        self.assertEqual(decode(braces, len(braces))["s"], "{" * 80)
        escaped = b'{"s":"\\"{}"}'
        self.assertEqual(decode(escaped, len(escaped))["s"], '"{}')

    def test_accepts_nesting_64(self):
        raw = b'{"k":' * 64 + b"1" + b"}" * 64
        self.assertIs(type(decode(raw, len(raw))), dict)

    def test_rejects_unsafe_json(self):
        deep = b'{"k":' * 65 + b"1" + b"}" * 65
        cases = [
            ("size", b"{}", 1, "size"),
            ("limit-bool", b"{}", True, "limit"),
            ("limit-neg", b"{}", -1, "limit"),
            ("type", "{}", 8, "type"),
            ("dup", b'{"a":1,"a":2}', 32, "duplicate key"),
            ("dup-nest", b'{"a":{"b":1,"b":2}}', 64, "duplicate key"),
            ("dup-escape", b'{"a":1,"\\u0061":2}', 64, "duplicate key"),
            ("nan", b'{"a":NaN}', 16, "nonfinite"),
            ("inf", b'{"a":Infinity}', 24, "nonfinite"),
            ("-inf", b'{"a":-Infinity}', 24, "nonfinite"),
            ("float", b'{"a":1.0}', 16, "float"),
            ("exp", b'{"a":1e2}', 16, "float"),
            ("nest", deep, len(deep), "nesting"),
            ("root-array", b"[1]", 8, "root"),
            ("root-null", b"null", 8, "root"),
            ("root-bool", b"true", 8, "root"),
            ("root-int", b"1", 8, "root"),
            ("root-str", b'"x"', 8, "root"),
            ("surr", b'{"a":"\\uD800"}', 32, "surrogate"),
            ("surr-rev", b'{"a":"\\uDC00\\uD800"}', 48, "surrogate"),
            ("surr-key", b'{"\\uD800":1}', 32, "surrogate"),
            ("surr-tail", b'{"a":"\\uD800A"}', 32, "surrogate"),
        ]
        for name, raw, limit, message in cases:
            with self.subTest(name=name):
                with self.assertRaisesRegex(ValueError, message):
                    decode(raw, limit)
        syntax = [
            ("trunc", b'{"a":', 16),
            ("utf8", b'{"a":"\xff"}', 16),
            ("extra", b"{}{}", 8),
            ("py-bool", b'{"a":True}', 16),
            ("py-none", b'{"a":None}', 16),
        ]
        for name, raw, limit in syntax:
            with self.subTest(name=name):
                with self.assertRaises(ValueError):
                    decode(raw, limit)
