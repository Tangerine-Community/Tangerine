"""run-5 #15: no document field reaches SQL text. Values are bound; a form id (a table name) is validated.

Stdlib only. Loads just the converter functions out of TangerineToMySQL.py (the module body connects to
CouchDB and MySQL at import), with a recording cursor and a stub pandas.
Run: uv run python server/src/modules/mysql/test_sql_binding.py
"""
import ast
import os

SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'TangerineToMySQL.py')
HOSTILE = "x' OR '1'='1"


class Cursor:
    rowcount = 1

    def __init__(self):
        self.calls = []

    def execute(self, sql, params=None):
        self.calls.append((sql, params))


class Frame:
    def __init__(self, rec):
        self.rec = rec

    def rename(self, **_):
        return self

    def to_sql(self, name, **_):
        self.rec.append(name)


def load():
    tree = ast.parse(open(SRC, encoding='utf-8').read())
    # Functions, plus UPPER_CASE module constants (e.g. the table-name pattern); never the connecting body.
    keep = [n for n in tree.body if isinstance(n, ast.FunctionDef) or (
        isinstance(n, ast.Assign) and any(isinstance(t, ast.Name) and t.id.isupper() for t in n.targets))]
    import re
    tables = []

    class Pd:
        @staticmethod
        def DataFrame(_rows):
            return Frame(tables)

        @staticmethod
        def read_sql(sql, _engine):
            raise RuntimeError('no table')

        @staticmethod
        def concat(*_a, **_k):
            return Frame(tables)

    cursor = Cursor()
    import sys
    g = {'re': re, 'sys': sys, 'pd': Pd, 'cursor': cursor, 'engine': None, 'mysqlDatabaseName': 'tdb',
         'mysql_connection': type('C', (), {'commit': lambda self: None})(), 'log': lambda *_: None}
    exec(compile(ast.Module(body=keep, type_ignores=[]), SRC, 'exec'), g)
    return g, cursor, tables


def assert_bound(cursor, value):
    assert cursor.calls, 'expected SQL to run'
    for sql, params in cursor.calls:
        assert value not in sql, 'value reached SQL text: ' + sql
        assert params and value in params, 'value not bound: %r %r' % (sql, params)


def test_response_admit():
    g, cursor, tables = load()
    g['convert_response']({'type': 'response', '_id': 'abc', 'data': {'formid': 'form-1'}})
    assert cursor.calls[0] == ('SELECT * FROM `tdb`.`form_1` WHERE ID=%s', ('abc',)), cursor.calls
    assert tables == ['form_1'], tables


def test_response_hostile_id_is_bound():
    g, cursor, _ = load()
    g['convert_response']({'type': 'response', '_id': HOSTILE, 'data': {'formid': 'form1'}})
    assert_bound(cursor, HOSTILE)


def test_response_bad_form_id_is_skipped():
    # 'form1\n': `$` matches before a trailing newline, so the pattern must match the WHOLE id.
    # The converter's own tables: a response must never write into (or replace) them.
    for bad in ['a;b', 'a.b', 'a`b', "a' OR 1=1", '', 'x' * 65, 'form1\n',
                'participant', 'CASE_INSTANCES', 'caseevent', 'eventform', 'case-instances']:
        g, cursor, tables = load()
        g['convert_response']({'type': 'response', '_id': 'abc', 'data': {'formid': bad}})
        assert cursor.calls == [] and tables == [], (bad, cursor.calls, tables)


def test_case_participant_event_ids_are_bound():
    g, cursor, _ = load()
    g['convert_case']({'type': 'case', '_id': HOSTILE, 'data': {}})
    assert_bound(cursor, HOSTILE)
    g, cursor, _ = load()
    g['convert_participant']({'type': 'participant', '_id': HOSTILE, 'caseId': 'c1', '_rev': '1', 'data': {}})
    assert_bound(cursor, HOSTILE)
    g, cursor, _ = load()
    g['convert_case_event']({'type': 'case-event', '_id': HOSTILE, 'id': 'x'})
    assert_bound(cursor, HOSTILE)
    g, cursor, _ = load()
    g['convert_event_form']({'type': 'event-form', '_id': HOSTILE, 'id': 'x'})
    assert_bound(cursor, HOSTILE)


if __name__ == '__main__':
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith('test_'):
            try:
                fn()
                print('PASS', name)
            except Exception as e:
                failed += 1
                print('FAIL', name, '-', e)
    raise SystemExit(1 if failed else 0)
