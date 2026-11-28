"""Synthetic university/orders metadata and controlled interpreter responses."""
from copy import deepcopy


def col(name, type_='integer', pk=False, fk=None):
    return {'name': name, 'type': type_, 'is_primary_key': pk, 'is_foreign_key': bool(fk),
            'references_table': fk[0] if fk else None, 'references_column': fk[1] if fk else None}


SCHEMA = {'tables': [
    {'name': 'students', 'columns': [col('student_id', pk=True), col('full_name', 'text'), col('department', 'text')]},
    {'name': 'courses', 'columns': [col('course_id', pk=True), col('course_name', 'text')]},
    {'name': 'enrollments', 'columns': [col('enrollment_id', pk=True), col('student_id', fk=('students', 'student_id')), col('course_id', fk=('courses', 'course_id'))]},
    {'name': 'grades', 'columns': [col('grade_id', pk=True), col('enrollment_id', fk=('enrollments', 'enrollment_id')), col('marks')]},
    {'name': 'orders', 'columns': [col('order_id', pk=True), col('order_date', 'date'), col('amount', 'numeric')]},
]}
SIMPLE = 'Show the top 5 courses by average marks.'
COMPLEX = ('Show the top 5 courses by average marks for students in the Computer Science department, '
           'with the number of distinct students per course. Include only courses with at least 10 distinct students.')
ABSENCE = 'Find students who have never enrolled in any course.'
BUSINESS = 'Which subjects are students struggling with most?'
TIME = 'Compare monthly orders this year.'

SIMPLE_SQL = ('SELECT c.course_name, AVG(g.marks) AS average_marks FROM courses c '
              'JOIN enrollments e ON e.course_id=c.course_id JOIN grades g ON g.enrollment_id=e.enrollment_id '
              'GROUP BY c.course_name ORDER BY average_marks DESC LIMIT 5')
COMPLEX_SQL = ('SELECT c.course_name, AVG(g.marks) AS average_marks, COUNT(DISTINCT s.student_id) AS student_count '
               'FROM courses c JOIN enrollments e ON e.course_id=c.course_id '
               'JOIN students s ON s.student_id=e.student_id JOIN grades g ON g.enrollment_id=e.enrollment_id '
               "WHERE s.department='Computer Science' GROUP BY c.course_name "
               'HAVING COUNT(DISTINCT s.student_id)>=10 ORDER BY average_marks DESC LIMIT 5')
ABSENCE_SQL = ('SELECT s.full_name FROM students s WHERE NOT EXISTS '
               '(SELECT 1 FROM enrollments e WHERE e.student_id=s.student_id)')
TIME_SQL = ("SELECT DATE_TRUNC('month', order_date) AS month, COUNT(*) AS order_count FROM orders "
            "WHERE order_date >= '2026-01-01' AND order_date < '2027-01-01' GROUP BY 1 ORDER BY 1 ASC")


def complex_ir():
    return {
        'status': 'READY', 'intent': 'COMPARE', 'tables': ['grades', 'courses', 'students', 'enrollments'],
        'metrics': [
            {'id': 'average_marks', 'aggregation': 'AVG', 'column': 'grades.marks', 'source_phrase': 'average marks'},
            {'id': 'student_count', 'aggregation': 'COUNT', 'column': 'students.student_id', 'entity': 'students',
             'distinct': True, 'source_phrase': 'number of distinct students per course'}],
        'dimensions': [{'column': 'courses.course_name', 'source_phrase': 'per course'}],
        'row_filter': {'kind': 'row', 'column': 'students.department', 'operator': 'eq', 'values': ['Computer Science'],
                       'source_phrase': 'Computer Science department'},
        'group_filter': {'kind': 'group', 'metric': 'student_count', 'operator': 'gte', 'values': [10],
                         'source_phrase': 'at least 10 distinct students'},
        'order_by': [{'metric': 'average_marks', 'direction': 'DESC'}], 'limit': 5,
    }


def simple_ir():
    return {'status': 'READY', 'intent': 'COMPARE', 'tables': ['courses', 'grades', 'enrollments'],
            'metrics': [{'id': 'average_marks', 'aggregation': 'AVG', 'column': 'grades.marks', 'source_phrase': 'average marks'}],
            'dimensions': [{'column': 'courses.course_name', 'source_phrase': 'courses'}],
            'order_by': [{'metric': 'average_marks', 'direction': 'DESC'}], 'limit': 5}


def absence_ir():
    return {'status': 'READY', 'intent': 'LIST', 'tables': ['students', 'enrollments'],
            'columns': ['students.full_name'],
            'row_filter': {'kind': 'exists', 'table': 'enrollments', 'negated': True,
                           'source_phrase': 'never enrolled in any course'}}


def time_ir():
    return {'status': 'READY', 'intent': 'TREND', 'tables': ['orders'],
            'metrics': [{'id': 'order_count', 'aggregation': 'COUNT', 'entity': 'orders', 'source_phrase': 'orders'}],
            'dimensions': [{'column': 'orders.order_date', 'grain': 'month', 'source_phrase': 'monthly orders'}],
            'time_ranges': [{'column': 'orders.order_date', 'start': '2026-01-01', 'end_exclusive': '2027-01-01', 'source_phrase': 'this year'}],
            'order_by': [{'column': 'orders.order_date', 'direction': 'ASC'}]}


def business_ir():
    return {'status': 'CLARIFY', 'intent': 'COMPARE', 'ambiguities': [
        {'source_phrase': 'struggling', 'question': 'Should struggling mean low average marks or a defined failure rate, and what threshold applies?'}]}
