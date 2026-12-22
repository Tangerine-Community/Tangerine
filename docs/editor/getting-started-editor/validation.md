# Validation

Validation checks an answer when the user taps **Next** or **Submit**. Open a question and select the
**Validation** tab.

| Field | What it does |
|---|---|
| **Valid if** | The answer is accepted only when this condition is **true**. Otherwise the user must correct it before going on. |
| **Error text** | The message shown when the answer is not accepted. |
| **Warn if** | Shows a warning when this condition is **true**. The user can check the answer and tap **Next** again to go on. |
| **Warning text** | The message shown with the warning. |
| **Allowed pattern** | Text and number questions: the characters the user may type. |
| **Minimum** and **Maximum** | Number questions: the smallest and largest number accepted. |

!!! note
    **Valid if** describes a **good** answer. **Warn if** describes a **doubtful** one.

In the conditions, `input.value` is the answer to this question and `getValue('name')` is the answer to
another question. Answers are text, so turn them into numbers with `parseInt()` or `Number()` before you
compare them.

## A warning and an error on one question

Here the usual answer is 5 or less, 6 and 7 are rare, and more than 7 is impossible:

- **Warn if**: `parseInt(input.value) > 5`
- **Valid if**: `parseInt(input.value) <= 7`

With 6 or 7 the user sees the warning and can go on. With 8 the user must correct the answer.

<img src="../media/validation-warn-error.png" alt="Validation tab with Warn if over 5 and Valid if 7 or less" width="570">

## A number in a range

For a number question, type the **Minimum**, the **Maximum** and the **Error text**. No code is needed.

<img src="../media/validation02.png" alt="Validation tab of an age question with a minimum and a maximum" width="570">

## An answer with an exact length

To accept a student number only when it has exactly 6 characters, use this **Valid if**:

    :::javascript
    input.value.length == 6

<img src="../media/validation03.png" alt="Validation tab of a student number with a length of 6" width="570">

## Decimals and codes

A **Number** question accepts whole numbers only. For a decimal, or for a code with a fixed shape, use a
**Text** question with two settings that work together:

- **Allowed pattern** limits what can be typed. Any other character is ignored as the user types.
- **Valid if** checks the whole answer.

| Answer | Allowed pattern | Valid if | Error text |
|---|---|---|---|
| Height in metres with two decimals, such as 1.25 | `[0-9.]` | `/^[0-2][.][0-9]{2}$/.test(input.value)` | Enter metres with two decimals, for example 1.25 |
| School code: two capital letters, a dash and four digits, such as AB-1234 | `[A-Z0-9-]` | `/^[A-Z]{2}-[0-9]{4}$/.test(input.value)` | Enter the code as AB-1234 |

How to read `/^[0-2][.][0-9]{2}$/`: `^` is the start of the answer, `[0-2]` is one digit from 0 to 2, `[.]` is
a point, `[0-9]{2}` is two digits, and `$` is the end.

<img src="../media/validation-pattern.png" alt="Validation tab of the height question with its allowed pattern and Valid if" width="570">

On the tablet, 1.2 is refused because it has one decimal, and A1-23 because it does not have the shape of a
code. The weight is a **Number** question with **Warn if** `input.value > 50`, so 62 shows only a warning.

<img src="../media/validation-examples.png" alt="Two answers refused with an error and one with a warning" width="300">

!!! note
    Tangerine has no input mask: it does not add the point or the dash for the user. Show the format in the
    **Hint Text**.

## Question/ Input Validation Examples
If, for example, a phone number should have more than 9 characters (10 or more), enter the following into "Valid if" for this item:
    
    :::javascript
    input.value.length > 9


<img src="../media/add_input.png" width="570">


Tangerine also allow you to compare the value entered in the current item to a value entered for another, earlier item. This might be the case, e.g. for attendance when observing a classroom. That is, when recording attendance, the number of children present should not exceed the number of children enrolled. Assume that a relevant variable name of the earlier item was "boys_enrolled" and the current items is about the boys present, this might be the validation logic to enter under "Valid if" for boys_present.

    :::javascript
    parseInt(input.value) <= inputs.boys_enrolled.value

<img src="../media/prior_valid.png" width="570">


If you want to validate that a number input is in between a particular range but also allow a 'No Reply' answer, use the below validation rule:

    :::javascript
    input.value >= 0 
    && input.value <= 10 
    || input.value == 999

Here we make sure that the user can only enter numbers between 0 and 10 but also 999 as a reply to this question.

To stop the user from ticking "No" or "NA" together with other options of a checkbox group, turn on **Mutually exclusive** on those options. No code is needed. Older forms do the same with a rule like the one below, where the variable name is TQ1, No is 0 and NA is 888:

    :::javascript
    (!getValue('TQ1').includes('888') && !getValue('TQ1').includes('0')) 
    || (getValue('TQ1').includes('888') 
    || getValue('TQ1').includes('0')) 
    && getValue('TQ1').length == 1

## Validation inside a repeatable group
The functions `groupIndex()` and `groupCount()` from [Skip logic inside a repeatable group](skip-logic.md#skip-logic-inside-a-repeatable-group) also work in Valid If. The examples use the same household form: a group named 'person' with the questions 'name', 'age' and 'code', and a question 'total_age' after the group.

**Check an answer against the copy's position**

Each member's code must be P1 for the first member, P2 for the second, and so on. Put this in the Valid If of 'code', and the message to show in its error text:

    :::javascript
    input.value === 'P' + (groupIndex() + 1)

**Check an answer against every copy**

'total_age' must equal the sum of all members' ages. 'person.0.age' is the age in the first copy, 'person.1.age' in the second, and so on. For a group of up to 4 members, put this in the Valid If of 'total_age':

    :::javascript
    parseInt(input.value) == (parseInt(getValue('person.0.age')) || 0)
      + (parseInt(getValue('person.1.age')) || 0)
      + (parseInt(getValue('person.2.age')) || 0)
      + (parseInt(getValue('person.3.age')) || 0)

Write one line for each copy the group can have, and set the group's **Max count** to the same number. A copy that was not added counts as 0.

In the screenshot below, the second member typed P1 instead of P2, and the total 40 does not match the ages 34 and 12. Both show their error and the form cannot be submitted until they are fixed.

<img src="../media/group-validation.png" width="570">