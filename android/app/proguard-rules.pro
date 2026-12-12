# The app uses no reflection, serialization or JNI, so R8's defaults and the
# libraries' own consumer rules are enough. Keep line numbers for crash reports.
-keepattributes SourceFile,LineNumberTable
