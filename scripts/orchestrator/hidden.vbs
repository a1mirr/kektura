' Window style 0 starts the console program hidden and without taking the focus. Waiting (True) keeps this process
' alive exactly as long as the command, so its pid tells whether the command still runs.
Dim shell, line, i, arg
Set shell = CreateObject("WScript.Shell")
For i = 0 To WScript.Arguments.Count - 1
  arg = WScript.Arguments(i)
  If InStr(arg, " ") > 0 Then arg = Chr(34) & arg & Chr(34)
  line = line & " " & arg
Next
WScript.Quit shell.Run(Trim(line), 0, True)
